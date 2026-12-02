from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import DataError

from main import app, engine
from test_booking import book
from test_waitlist import entry_for, free_window, join, members


@pytest.fixture
def admin_group(members):
    admin, owner, waiter, other = members
    admin_id = admin.get("/session").json()["member"]["id"]
    set_role(admin_id, "admin")
    try:
        yield admin, owner, waiter, other, admin_id
    finally:
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM admin_audit_logs WHERE admin_id = :id"), {"id": admin_id})


def set_role(member_id, role):
    with engine.begin() as connection:
        connection.execute(text("UPDATE members SET role = CAST(:role AS member_role) WHERE id = :id"),
                           {"id": member_id, "role": role})


def test_admin_authorization_uses_current_database_role(admin_group):
    admin, member, _, _, admin_id = admin_group
    payload = {"member_id": 1, "start": "2030-01-01T09:00:00+05:30", "duration": 60, "desk_ids": [1]}
    endpoints = [
        ("GET", "/admin/members", None),
        ("GET", "/admin/reservations", None),
        ("GET", "/admin/waitlist", None),
        ("GET", "/admin/audit-logs", None),
        ("POST", "/admin/reservations", payload),
        ("POST", "/admin/reservations/00000000-0000-0000-0000-000000000000/cancel", {"reason": "test"}),
    ]
    assert member.get("/session").json()["role"] == "user"
    assert admin.get("/session").json()["role"] == "admin"
    with TestClient(app) as anonymous:
        for method, path, body in endpoints:
            assert anonymous.request(method, path, json=body).status_code == 401
            assert member.request(method, path, json=body).status_code == 403
    directory = admin.get("/admin/members", params={"limit": 1})
    assert directory.status_code == 200, directory.text
    item, = directory.json()["items"]
    assert "password_hash" not in item
    assert directory.json()["has_more"] is True
    set_role(admin_id, "user")
    assert admin.get("/session").json()["role"] == "user"
    assert admin.get("/admin/audit-logs").status_code == 403


def test_admin_booking_cancellation_and_waitlist_are_audited(admin_group):
    admin, owner, waiter, other, admin_id = admin_group
    start, desks = free_window(owner)
    owner_id = owner.get("/session").json()["member"]["id"]
    payload = {"member_id": owner_id, "start": start.isoformat(), "duration": 60, "desk_ids": desks}
    self_booking = admin.post("/admin/reservations", json={**payload, "member_id": admin_id})
    assert self_booking.status_code == 422
    assert admin.get("/reservations").json() == []
    audit = admin.get("/admin/audit-logs").json()["items"]
    assert all(log["admin_email"] != admin.get("/session").json()["member"]["email"] for log in audit)
    assert admin.post("/admin/reservations", json={**payload, "member_id": 2_000_000_000}).status_code == 404
    created = admin.post("/admin/reservations", json=payload)
    assert created.status_code == 201, created.text
    reservation = created.json()
    assert owner.get("/reservations").json() == [reservation]
    assert other.get("/reservations").json() == []
    bookings = admin.get("/admin/reservations", params={
        "day": start.date().isoformat(), "desk": "d-01", "member_id": owner_id, "status": "upcoming",
    })
    assert bookings.status_code == 200, bookings.text
    booking, = bookings.json()["items"]
    assert booking["id"] == reservation["id"]
    assert booking["member_id"] == owner_id

    queued = join(waiter, start)
    assert queued.status_code == 201
    entry_id = queued.json()["id"]
    queue = admin.get("/admin/waitlist", params={"status": "queued"})
    assert queue.status_code == 200, queue.text
    assert entry_id in [entry["id"] for entry in queue.json()["items"]]
    url = f"/admin/reservations/{reservation['id']}/cancel"
    assert admin.post(url, json={"reason": "   "}).status_code == 422
    assert entry_for(waiter, entry_id)["status"] == "queued"
    cancelled = admin.post(url, json={"reason": "  Floor maintenance  "})
    assert cancelled.status_code == 200, cancelled.text
    assert admin.post(url, json={"reason": "Retry"}).json() == cancelled.json()
    assert owner.get("/reservations").json()[0]["cancelled_at"] is not None
    offer = entry_for(waiter, entry_id)["offer"]
    assert offer is not None
    assert admin.post("/admin/reservations", json={**payload, "desk_ids": [desks[0]]}).status_code == 409

    response = admin.get("/admin/audit-logs")
    assert response.status_code == 200, response.text
    logs = [log for log in response.json()["items"] if log["reservation_id"] == reservation["id"]]
    assert [(log["action"], log["reason"]) for log in logs] == [
        ("reservation_cancelled", "Floor maintenance"), ("reservation_created", None),
    ]
    assert all(log["member_email"] == booking["member_email"] for log in logs)


def test_admin_and_member_booking_cannot_double_book(admin_group):
    admin, owner, member, _, _ = admin_group
    start, desks = free_window(owner)
    start += timedelta(minutes=30)
    owner_id = owner.get("/session").json()["member"]["id"]
    barrier = Barrier(2)

    def admin_book():
        barrier.wait(timeout=10)
        return admin.post("/admin/reservations", json={
            "member_id": owner_id, "start": start.isoformat(), "duration": 60, "desk_ids": [desks[0]],
        })

    def member_book():
        barrier.wait(timeout=10)
        return book(member, start, 60, [desks[0]])

    with ThreadPoolExecutor(max_workers=2) as pool:
        admin_request = pool.submit(admin_book)
        member_request = pool.submit(member_book)
        admin_status = admin_request.result(timeout=15).status_code
        member_status = member_request.result(timeout=15).status_code
    assert sorted((admin_status, member_status)) == [201, 409]
    assert len(owner.get("/reservations").json()) + len(member.get("/reservations").json()) == 1
    logs = admin.get("/admin/audit-logs").json()["items"]
    owner_email = owner.get("/session").json()["member"]["email"]
    assert sum(log["member_email"] == owner_email for log in logs) == (admin_status == 201)



def test_member_role_is_a_postgres_enum(admin_group):
    admin, member, _, _, admin_id = admin_group
    assert member.get("/session").json()["role"] == "user"
    assert admin.get("/session").json()["role"] == "admin"
    with engine.connect() as connection:
        enum_values = connection.execute(text("""
            SELECT enumlabel FROM pg_enum
            WHERE enumtypid = CAST('member_role' AS regtype) ORDER BY enumsortorder
        """)).scalars().all()
        assert enum_values == ["user", "admin"]
        assert connection.execute(text("""
            SELECT pg_typeof(role)::text FROM members WHERE id = :id
        """), {"id": admin_id}).scalar_one() == "member_role"
    with pytest.raises(DataError) as error:
        set_role(admin_id, "member")
    assert error.value.orig.sqlstate == "22P02"
    assert admin.get("/session").json()["role"] == "admin"
