from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from main import app, engine
from test_booking import book, choices, upcoming_weekday
from waitlist import run_once


@pytest.fixture
def members():
    clients = []
    member_ids = []
    try:
        for _ in range(4):
            client = TestClient(app)
            clients.append(client)
            response = client.post("/signup", json={
                "name": "Waitlist test", "email": f"waitlist-{uuid4().hex}@example.test",
                "password": "local-waitlist-test",
            })
            assert response.status_code == 201, response.text
            member_ids.append(response.json()["id"])
        yield clients
    finally:
        for client in clients:
            client.close()
        if member_ids:
            with engine.begin() as connection:
                params = {"members": member_ids}
                connection.execute(text("""
                    DELETE FROM desk_allocations WHERE reservation_id IN (
                        SELECT id FROM reservations WHERE member_id = ANY(:members)
                    ) OR offer_id IN (
                        SELECT o.id FROM waitlist_offers o JOIN waitlist_entries e ON e.id = o.entry_id
                        WHERE e.member_id = ANY(:members)
                    )
                """), params)
                connection.execute(text("""
                    DELETE FROM waitlist_offers WHERE entry_id IN (
                        SELECT id FROM waitlist_entries WHERE member_id = ANY(:members)
                    )
                """), params)
                for table in ("waitlist_entries", "reservations"):
                    connection.execute(text(f"DELETE FROM {table} WHERE member_id = ANY(:members)"), params)
                connection.execute(text("DELETE FROM members WHERE id = ANY(:members)"), params)


def free_window(client):
    start = upcoming_weekday()
    for _ in range(12):
        desks = choices(client, start, 120)
        if all(desk["available"] for desk in desks):
            return start, [desk["id"] for desk in desks]
        start += timedelta(days=7)
    pytest.fail("No unoccupied test window found")


def join(client, start, duration=60):
    return client.post("/waitlist", json={"start": start.isoformat(), "duration": duration})


def entry_for(client, entry_id):
    response = client.get("/waitlist")
    assert response.status_code == 200, response.text
    return next(entry for entry in response.json() if entry["id"] == entry_id)


def cancel(client, reservation):
    return client.post(f"/reservations/{reservation['id']}/cancel")


def test_waitlist_exact_window_and_accept_retry(members):
    owner, oldest, eligible, other = members
    start, desks = free_window(owner)
    with TestClient(app) as anonymous:
        assert anonymous.get("/waitlist").status_code == 401
    assert join(oldest, start, 45).status_code == 422
    assert join(oldest, start).status_code == 409

    first = book(owner, start, 120, desks)
    assert first.status_code == 201
    queued = join(oldest, start, 120)
    assert queued.status_code == 201
    duplicate = join(oldest, start, 120)
    assert duplicate.status_code == 200
    assert duplicate.json()["id"] == queued.json()["id"]
    next_entry = join(eligible, start)
    assert next_entry.status_code == 201
    entry_id = next_entry.json()["id"]

    assert cancel(owner, first.json()).status_code == 200
    assert entry_for(oldest, queued.json()["id"])["status"] == "offered"
    offer = entry_for(eligible, entry_id)["offer"]
    assert offer
    older_offer = entry_for(oldest, queued.json()["id"])["offer"]
    assert older_offer["desk"] != offer["desk"]
    assert other.delete(f"/waitlist/{entry_id}").status_code == 404
    url = f"/waitlist/offers/{offer['id']}/accept"
    assert other.post(url).status_code == 404
    accepted = eligible.post(url)
    assert accepted.status_code == 200, accepted.text
    assert eligible.post(url).json() == accepted.json()
    assert accepted.json()["desks"] == [offer["desk"]]
    assert entry_for(eligible, entry_id)["status"] == "booked"


def test_promotion_skips_ineligible_and_expiry_recovers(members):
    owner, long_waiter, first_waiter, second_waiter = members
    start, desks = free_window(owner)
    sole = book(owner, start, 60, [desks[0]])
    rest = book(owner, start, 120, desks[1:])
    later = book(owner, start + timedelta(hours=1), 60, [desks[0]])
    assert sole.status_code == rest.status_code == later.status_code == 201
    long_id = join(long_waiter, start, 120).json()["id"]
    first_id = join(first_waiter, start).json()["id"]
    second_id = join(second_waiter, start).json()["id"]

    barrier = Barrier(2)

    def release():
        barrier.wait(timeout=10)
        return cancel(owner, sole.json())

    def race_direct_booking():
        barrier.wait(timeout=10)
        return book(owner, start, 60, [desks[0]])

    with ThreadPoolExecutor(max_workers=2) as pool:
        releasing = pool.submit(release)
        direct = pool.submit(race_direct_booking)
        assert releasing.result(timeout=15).status_code == 200
        assert direct.result(timeout=15).status_code == 409

    assert entry_for(long_waiter, long_id)["status"] == "queued"
    offer = entry_for(first_waiter, first_id)["offer"]
    assert offer is not None
    assert entry_for(second_waiter, second_id)["status"] == "queued"
    assert not any(desk["available"] for desk in choices(owner, start, 60))

    with engine.begin() as connection:
        connection.execute(text("""
            UPDATE waitlist_offers SET expires_at = clock_timestamp() - interval '1 second'
            WHERE id = :id
        """), {"id": offer["id"]})

    restarted_worker = create_engine(engine.url)
    try:
        with ThreadPoolExecutor(max_workers=3) as pool:
            sweeps = [pool.submit(run_once, restarted_worker) for _ in range(2)]
            accept = pool.submit(first_waiter.post, f"/waitlist/offers/{offer['id']}/accept")
            for sweep in sweeps:
                sweep.result(timeout=15)
            assert accept.result(timeout=15).status_code == 409
    finally:
        restarted_worker.dispose()

    assert entry_for(first_waiter, first_id)["status"] == "expired"
    assert entry_for(long_waiter, long_id)["status"] == "queued"
    promoted = entry_for(second_waiter, second_id)["offer"]
    assert promoted["desk"] == offer["desk"]
    with engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM waitlist_offers WHERE entry_id = :id"),
                                  {"id": second_id}).scalar_one() == 1
    assert second_waiter.delete(f"/waitlist/{second_id}").status_code == 204
    assert second_waiter.delete(f"/waitlist/{second_id}").status_code == 204
    assert entry_for(second_waiter, second_id)["status"] == "withdrawn"
    assert any(desk["available"] for desk in choices(owner, start, 60))
