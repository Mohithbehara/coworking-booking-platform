"""Integration tests. Use a migrated disposable PostgreSQL database."""
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta
from threading import Barrier

from fastapi.testclient import TestClient

from main import app, location


def account(email, password_key):
    client = TestClient(app)
    response = client.post("/session", json={"email": email, "password": os.environ[password_key]})
    assert response.status_code == 200, response.text
    return client


def upcoming_weekday():
    day = datetime.now(location).date() + timedelta(days=7)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return datetime.combine(day, time(10), location)


def choices(client, start, duration):
    response = client.get("/availability", params={"start": start.isoformat(), "duration": duration})
    assert response.status_code == 200, response.text
    return response.json()["desks"]


def book(client, start, duration, desks):
    return client.post("/reservations", json={
        "start": start.isoformat(), "duration": duration, "desk_ids": desks
    })


def test_concurrent_multi_desk_booking_and_cancellation():
    start = upcoming_weekday()
    later = start + timedelta(hours=1)
    group = account("mia@example.test", "DEMO_MEMBER_1_PASSWORD")
    single = account("noah@example.test", "DEMO_MEMBER_2_PASSWORD")
    desks = choices(group, start, 120)
    assert len(desks) == 24
    free = [desk["id"] for desk in desks if desk["available"]]
    first, contested = free[:2]
    barrier = Barrier(2)

    def compete(client, begin, duration, desk_ids):
        barrier.wait(timeout=10)
        return client, book(client, begin, duration, desk_ids)

    with ThreadPoolExecutor(max_workers=2) as pool:
        group_attempt = pool.submit(compete, group, start, 90, [first, contested])
        single_attempt = pool.submit(compete, single, later, 60, [contested])
        results = [group_attempt.result(timeout=15), single_attempt.result(timeout=15)]

    results.sort(key=lambda pair: pair[1].status_code)
    winner, accepted = results[0]
    loser, rejected = results[1]
    assert (accepted.status_code, rejected.status_code) == (201, 409), [response.text for _, response in results]
    booking = accepted.json()
    cancel_url = f"/reservations/{booking['id']}/cancel"
    try:
        assert all(row["id"] != booking["id"] for row in loser.get("/reservations").json())
        assert loser.post(cancel_url).status_code == 404
        availability = {desk["id"]: desk["available"] for desk in choices(group, later, 60)}
        assert not availability[contested]
        assert availability[first] == (winner is single)
        end = datetime.fromisoformat(booking["ends_at"])
        assert any(desk["id"] == contested and desk["available"] for desk in choices(group, end, 60))
    finally:
        cancelled = winner.post(cancel_url)
        assert cancelled.status_code == 200, cancelled.text

    assert winner.post(cancel_url).json() == cancelled.json()
    assert all(desk["available"] for desk in choices(group, start, 120) if desk["id"] in (first, contested))
    blocker = book(single, later, 60, [contested])
    assert blocker.status_code == 201, blocker.text
    try:
        before = group.get("/reservations").json()
        failed_group = book(group, start, 90, [first, contested])
        assert failed_group.status_code == 409, failed_group.text
        assert group.get("/reservations").json() == before
        assert any(desk["id"] == first and desk["available"] for desk in choices(group, start, 90))
    finally:
        assert single.post(f"/reservations/{blocker.json()['id']}/cancel").status_code == 200

    reopened = book(loser, start, 90, [first, contested])
    assert reopened.status_code == 201, reopened.text
    assert loser.post(f"/reservations/{reopened.json()['id']}/cancel").status_code == 200


def test_rejects_invalid_and_unauthenticated_requests():
    start = upcoming_weekday()
    member = account("mia@example.test", "DEMO_MEMBER_1_PASSWORD")
    before = member.get("/reservations").json()
    assert book(TestClient(app), start, 60, [1]).status_code == 401
    for begin, duration, desks in (
        (start, 60, []),
        (start, 60, [1, 1]),
        (start, 60, [99999]),
        (start, 45, [1]),
        (start - timedelta(days=14), 60, [1]),
        (start.replace(hour=17, minute=30), 60, [1]),
        (start.replace(minute=15), 60, [1]),
        (start.replace(tzinfo=None), 60, [1]),
    ):
        response = book(member, begin, duration, desks)
        assert response.status_code == 422, response.text
    assert member.get("/reservations").json() == before
