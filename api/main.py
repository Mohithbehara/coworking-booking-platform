import hmac
import os
import re
from datetime import UTC, date, datetime, timedelta
from hashlib import scrypt
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import Cookie, Depends, FastAPI, HTTPException, Query, Response
from itsdangerous import BadSignature, URLSafeTimedSerializer
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from waitlist import close_offer, database_now, free_desk, lock_floor, promote


engine = create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)
signer = URLSafeTimedSerializer(os.environ["SESSION_SECRET"], salt="cowork-member")
session_age = 8 * 60 * 60
location = ZoneInfo(os.getenv("LOCATION_TIMEZONE", "Asia/Kolkata"))
durations = sorted(set(map(int, os.getenv("BOOKING_DURATIONS", "60,90,120").split(","))))
secure_cookie = os.getenv("SECURE_COOKIES", "false").lower() == "true"
demo_passwords = {
    "mia@example.test": os.environ["DEMO_MEMBER_1_PASSWORD"],
    "noah@example.test": os.environ["DEMO_MEMBER_2_PASSWORD"],
}

app = FastAPI(title="Common Ground booking API")


class Credentials(BaseModel):
    email: str
    password: str = Field(max_length=256)


class SignupRequest(Credentials):
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=256)
    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", "email", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("email")
    @classmethod
    def validate_email(cls, value):
        if not re.fullmatch(r"[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+", value):
            raise ValueError("Enter a valid email address.")
        return value.lower()


class WaitlistRequest(BaseModel):
    start: datetime
    duration: int


class ReservationRequest(WaitlistRequest):
    desk_ids: list[int] = Field(min_length=1, max_length=25)


def member_session(cowork_session: str | None = Cookie(default=None)):
    if cowork_session:
        try:
            return signer.loads(cowork_session, max_age=session_age)
        except BadSignature:
            pass
    raise HTTPException(401, "Sign in to continue.")


def booking_interval(start: datetime, duration: int):
    if start.utcoffset() is None or duration not in durations:
        raise HTTPException(422, "Choose a supported duration and a start with a time zone.")
    local_start = start.astimezone(location)
    end = start.astimezone(UTC) + timedelta(minutes=duration)
    local_end = end.astimezone(location)
    if (
        start <= datetime.now(UTC)
        or local_start.weekday() >= 5
        or local_start.minute % 30
        or local_start.second
        or local_start.microsecond
        or local_start.hour < 9
        or local_end.date() != local_start.date()
        or (local_end.hour, local_end.minute, local_end.second) > (18, 0, 0)
    ):
        raise HTTPException(422, "Choose a future half-hour start that fits within weekday opening hours.")
    return {"start": start, "end": end}


def reservation_payload(connection, reservation_id, member_id):
    row = connection.execute(text("""
        SELECT r.id, r.starts_at, r.ends_at, r.cancelled_at,
            ARRAY(SELECT d.label FROM desk_allocations a JOIN desks d ON d.id = a.desk_id
                WHERE a.reservation_id = r.id ORDER BY d.label) AS desks
        FROM reservations r WHERE r.id = :id AND r.member_id = :member
    """), {"id": reservation_id, "member": member_id}).mappings().one()
    return dict(row)


def password_digest(password: str, salt: bytes) -> str:
    return scrypt(password.encode(), salt=salt, n=2**17, r=8, p=1, maxmem=256 * 1024**2).hex()


def set_session(response: Response, member: dict):
    response.set_cookie("cowork_session", signer.dumps(member), max_age=session_age,
                        httponly=True, secure=secure_cookie, samesite="lax")


@app.post("/signup", status_code=201)
def signup(request: SignupRequest, response: Response):
    salt = os.urandom(16)
    password_hash = f"{salt.hex()}:{password_digest(request.password, salt)}"
    with engine.begin() as connection:
        row = connection.execute(text("""
            INSERT INTO members (email, name, password_hash)
            VALUES (:email, :name, :password_hash)
            ON CONFLICT (email) DO NOTHING
            RETURNING id, email, name
        """), {"email": request.email, "name": request.name, "password_hash": password_hash}).mappings().one_or_none()
        if row is None:
            raise HTTPException(409, "An account already exists for this email.")
        member = dict(row)
    set_session(response, member)
    return member


@app.post("/session")
def login(credentials: Credentials, response: Response):
    email = credentials.email.strip().lower()
    with engine.connect() as connection:
        row = connection.execute(text(
            "SELECT id, email, name, password_hash FROM members WHERE email = :email"
        ), {"email": email}).mappings().one_or_none()
    if row is None:
        raise HTTPException(401, "Email or password is incorrect.")
    member = dict(row)
    stored_hash = member.pop("password_hash")
    if stored_hash is not None:
        salt, expected = stored_hash.split(":")
        valid = hmac.compare_digest(password_digest(credentials.password, bytes.fromhex(salt)), expected)
    else:
        expected = demo_passwords.get(email)
        valid = expected is not None and hmac.compare_digest(credentials.password.encode(), expected.encode())
    if not valid:
        raise HTTPException(401, "Email or password is incorrect.")
    set_session(response, member)
    return member


@app.get("/session")
def get_session(member=Depends(member_session)):
    return {"member": member, "timezone": location.key, "durations": durations,
            "role": current_role(member["id"])}


def current_role(member_id):
    with engine.connect() as connection:
        role = connection.execute(text("SELECT role FROM members WHERE id = :id"),
                                  {"id": member_id}).scalar_one_or_none()
    if role is None:
        raise HTTPException(401, "Sign in to continue.")
    return role


def require_admin(member=Depends(member_session)):
    if current_role(member["id"]) != "admin":
        raise HTTPException(403, "Admin access is required.")
    return member


@app.delete("/session", status_code=204)
def logout():
    response = Response(status_code=204)
    response.delete_cookie("cowork_session", httponly=True, secure=secure_cookie, samesite="lax")
    return response


@app.get("/availability")
def availability(start: datetime, duration: int, member=Depends(member_session)):
    interval = booking_interval(start, duration)
    with engine.connect() as connection:
        desks = connection.execute(text("""
            SELECT d.id, d.label, d.grid_row, d.grid_column,
                NOT EXISTS (
                    SELECT 1 FROM desk_allocations a
                    WHERE a.desk_id = d.id AND a.released_at IS NULL
                    AND a.reserved_period && tstzrange(:start, :end, '[)')
                ) AS available
            FROM desks d ORDER BY d.id
        """), interval).mappings()
        return {"starts_at": start, "ends_at": interval["end"], "desks": [dict(d) for d in desks]}


@app.post("/reservations", status_code=201)
def create_reservation(request: ReservationRequest, member=Depends(member_session)):
    return book_for_member(request, member["id"])


def audit_reservation(connection, admin_id, reservation_id, action, reason=None):
    connection.execute(text("""
        INSERT INTO admin_audit_logs (admin_id, reservation_id, action, reason)
        VALUES (:admin, :reservation, :action, :reason)
    """), {"admin": admin_id, "reservation": reservation_id, "action": action, "reason": reason})


def book_for_member(request, member_id, admin_id=None):
    interval = booking_interval(request.start, request.duration)
    desk_ids = sorted(set(request.desk_ids))
    if len(desk_ids) != len(request.desk_ids):
        raise HTTPException(422, "Select each desk only once.")
    params = {**interval, "id": uuid4(), "member": member_id}
    try:
        with engine.begin() as connection:
            lock_floor(connection)
            if interval["start"] <= database_now(connection):
                raise HTTPException(422, "Choose a future start.")
            if admin_id is not None:
                exists = connection.execute(text("SELECT id FROM members WHERE id = :member"),
                                            params).scalar_one_or_none()
                if exists is None:
                    raise HTTPException(404, "Member not found.")
            known = connection.execute(text(
                "SELECT count(*) FROM desks WHERE id = ANY(:desks)"
            ), {"desks": desk_ids}).scalar_one()
            if known != len(desk_ids):
                raise HTTPException(422, "One or more selected desks do not exist.")
            connection.execute(text("""
                INSERT INTO reservations (id, member_id, starts_at, ends_at)
                VALUES (:id, :member, :start, :end)
            """), params)
            connection.execute(text("""
                INSERT INTO desk_allocations (reservation_id, desk_id, reserved_period)
                SELECT :id, id, tstzrange(:start, :end, '[)')
                FROM desks WHERE id = ANY(:desks) ORDER BY id
            """), {**params, "desks": desk_ids})
            if admin_id is not None:
                audit_reservation(connection, admin_id, params["id"], "reservation_created")
            result = reservation_payload(connection, params["id"], member_id)
    except IntegrityError as error:
        if getattr(getattr(error.orig, "diag", None), "constraint_name", None) != "desk_allocations_no_overlap":
            raise
        raise HTTPException(409, "Some selected desks were just booked. Review the updated floor plan.") from error
    return result


@app.get("/reservations")
def list_reservations(member=Depends(member_session)):
    with engine.connect() as connection:
        rows = connection.execute(text("""
            SELECT r.id, r.starts_at, r.ends_at, r.cancelled_at,
                ARRAY(SELECT d.label FROM desk_allocations a JOIN desks d ON d.id = a.desk_id
                    WHERE a.reservation_id = r.id ORDER BY d.label) AS desks
            FROM reservations r WHERE r.member_id = :member ORDER BY r.starts_at DESC
        """), {"member": member["id"]}).mappings()
        return [dict(row) for row in rows]


@app.post("/reservations/{reservation_id}/cancel")
def cancel(reservation_id: UUID, member=Depends(member_session)):
    return cancel_reservation(reservation_id, member["id"])


def cancel_reservation(reservation_id, member_id=None, admin_id=None, reason=None):
    params = {"id": reservation_id, "member": member_id}
    with engine.begin() as connection:
        lock_floor(connection)
        row = connection.execute(text("""
            SELECT starts_at, cancelled_at, member_id FROM reservations
            WHERE id = :id AND (CAST(:member AS integer) IS NULL OR member_id = :member) FOR UPDATE
        """), params).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "Reservation not found.")
        if row["cancelled_at"] is None:
            now = database_now(connection)
            if row["starts_at"] <= now:
                raise HTTPException(409, "This reservation has already started.")
            connection.execute(text(
                "UPDATE reservations SET cancelled_at = :now WHERE id = :id"
            ), {**params, "now": now})
            connection.execute(text(
                "UPDATE desk_allocations SET released_at = :now WHERE reservation_id = :id AND released_at IS NULL"
            ), {**params, "now": now})
            promote(connection)
            if admin_id is not None:
                audit_reservation(connection, admin_id, reservation_id, "reservation_cancelled", reason)
        return reservation_payload(connection, reservation_id, row["member_id"])


WAITLIST_QUERY = """
    SELECT e.id, e.starts_at, e.ends_at, e.created_at, e.status,
        CASE WHEN o.id IS NOT NULL THEN jsonb_build_object(
            'id', o.id, 'desk', d.label, 'expires_at', o.expires_at
        ) END AS offer
    FROM waitlist_entries e
    LEFT JOIN waitlist_offers o ON o.entry_id = e.id AND o.status = 'active'
    LEFT JOIN desks d ON d.id = o.desk_id
"""


@app.post("/waitlist", status_code=201)
def join_waitlist(request: WaitlistRequest, response: Response, member=Depends(member_session)):
    interval = booking_interval(request.start, request.duration)
    params = {**interval, "id": uuid4(), "member": member["id"]}
    with engine.begin() as connection:
        lock_floor(connection)
        if interval["start"] <= database_now(connection):
            raise HTTPException(422, "Choose a future start.")
        existing = connection.execute(text(WAITLIST_QUERY + """
            WHERE e.member_id = :member AND e.starts_at = :start AND e.ends_at = :end
            AND e.status IN ('queued', 'offered')
        """), params).mappings().one_or_none()
        if existing is not None:
            response.status_code = 200
            return dict(existing)
        if free_desk(connection, interval["start"], interval["end"]) is not None:
            raise HTTPException(409, "A desk is available for this time. Refresh the floor plan.")
        connection.execute(text("""
            INSERT INTO waitlist_entries (id, member_id, starts_at, ends_at)
            VALUES (:id, :member, :start, :end)
        """), params)
        return dict(connection.execute(text(WAITLIST_QUERY + " WHERE e.id = :id"), params).mappings().one())


@app.get("/waitlist")
def list_waitlist(member=Depends(member_session)):
    with engine.connect() as connection:
        entries = connection.execute(text(WAITLIST_QUERY + """
            WHERE e.member_id = :member ORDER BY e.created_at DESC, e.id DESC
        """), {"member": member["id"]}).mappings()
        return [dict(entry) for entry in entries]


@app.delete("/waitlist/{entry_id}", status_code=204)
def leave_waitlist(entry_id: UUID, member=Depends(member_session)):
    params = {"id": entry_id, "member": member["id"]}
    with engine.begin() as connection:
        lock_floor(connection)
        entry = connection.execute(text(WAITLIST_QUERY + """
            WHERE e.id = :id AND e.member_id = :member
        """), params).mappings().one_or_none()
        if entry is None:
            raise HTTPException(404, "Waitlist entry not found.")
        if entry["status"] == "queued":
            connection.execute(text("UPDATE waitlist_entries SET status = 'withdrawn' WHERE id = :id"), params)
        elif entry["status"] == "offered":
            now = database_now(connection)
            offer_id = UUID(entry["offer"]["id"])
            deadline = connection.execute(text("SELECT expires_at FROM waitlist_offers WHERE id = :id"),
                                          {"id": offer_id}).scalar_one()
            offer_status, entry_status = ("expired", "expired") if deadline <= now else ("declined", "withdrawn")
            close_offer(connection, offer_id, entry_id, offer_status, entry_status, now)
            promote(connection)
    return Response(status_code=204)


@app.post("/waitlist/offers/{offer_id}/accept")
def accept_waitlist_offer(offer_id: UUID, member=Depends(member_session)):
    params = {"offer": offer_id, "member": member["id"]}
    with engine.begin() as connection:
        lock_floor(connection)
        offer = connection.execute(text("""
            SELECT o.entry_id, o.expires_at, o.status, o.reservation_id, e.starts_at, e.ends_at
            FROM waitlist_offers o JOIN waitlist_entries e ON e.id = o.entry_id
            WHERE o.id = :offer AND e.member_id = :member
        """), params).mappings().one_or_none()
        if offer is None:
            raise HTTPException(404, "Waitlist offer not found.")
        if offer["status"] == "accepted":
            return reservation_payload(connection, offer["reservation_id"], member["id"])
        now = database_now(connection)
        if offer["status"] == "active" and now < offer["expires_at"]:
            params.update(id=uuid4(), entry=offer["entry_id"], start=offer["starts_at"], end=offer["ends_at"])
            connection.execute(text("""
                INSERT INTO reservations (id, member_id, starts_at, ends_at)
                VALUES (:id, :member, :start, :end)
            """), params)
            connection.execute(text("""
                UPDATE desk_allocations SET reservation_id = :id, offer_id = NULL
                WHERE offer_id = :offer AND released_at IS NULL RETURNING id
            """), params).scalar_one()
            connection.execute(text("""
                UPDATE waitlist_offers SET status = 'accepted', reservation_id = :id WHERE id = :offer
            """), params)
            connection.execute(text("UPDATE waitlist_entries SET status = 'booked' WHERE id = :entry"), params)
            return reservation_payload(connection, params["id"], member["id"])
        if offer["status"] == "active":
            promote(connection)
    raise HTTPException(409, "This offer is no longer available.")


class AdminBookingRequest(ReservationRequest):
    member_id: int = Field(gt=0)


class AdminCancellation(BaseModel):
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason", mode="before")
    @classmethod
    def trim_reason(cls, value):
        return value.strip() if isinstance(value, str) else value


def admin_page(sql, params, limit, offset):
    with engine.connect() as connection:
        rows = connection.execute(text(sql + " LIMIT :limit OFFSET :offset"),
                                  {**params, "limit": limit + 1, "offset": offset}).mappings().all()
    return {"items": [dict(row) for row in rows[:limit]], "has_more": len(rows) > limit}


@app.get("/admin/reservations", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_reservations(
    day: date | None = None,
    desk: str = Query("", max_length=40),
    search: str = Query("", max_length=254),
    member_id: int | None = Query(None, gt=0),
    status: Literal["upcoming", "in_progress", "past", "cancelled"] | None = None,
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    return admin_page("""
        WITH bookings AS (
            SELECT r.id, r.member_id, m.name AS member_name, m.email AS member_email,
                r.starts_at, r.ends_at, r.cancelled_at,
                CASE WHEN r.cancelled_at IS NOT NULL THEN 'cancelled'
                    WHEN r.starts_at > CURRENT_TIMESTAMP THEN 'upcoming'
                    WHEN r.ends_at > CURRENT_TIMESTAMP THEN 'in_progress'
                    ELSE 'past' END AS status,
                ARRAY(SELECT d.label FROM desk_allocations a JOIN desks d ON d.id = a.desk_id
                      WHERE a.reservation_id = r.id ORDER BY d.label) AS desks
            FROM reservations r JOIN members m ON m.id = r.member_id
            WHERE (CAST(:day AS date) IS NULL OR CAST(timezone(:timezone, r.starts_at) AS date) = :day)
                AND (CAST(:member AS integer) IS NULL OR r.member_id = :member)
                AND (:search = '' OR strpos(lower(m.name), :search) > 0 OR strpos(lower(m.email), :search) > 0)
        )
        SELECT * FROM bookings
        WHERE (:desk = '' OR :desk = ANY(desks))
          AND (CAST(:status AS text) IS NULL OR status = :status)
        ORDER BY starts_at DESC, id DESC
    """, {"day": day, "timezone": location.key, "member": member_id, "desk": desk.strip().upper(),
          "status": status, "search": search.strip().lower()}, limit, offset)


@app.post("/admin/reservations", status_code=201, tags=["admin"])
def admin_book(request: AdminBookingRequest, admin=Depends(require_admin)):
    if request.member_id == admin["id"]:
        raise HTTPException(422, "Book on behalf requires another member. Use Book a desk for yourself.")
    return book_for_member(request, request.member_id, admin_id=admin["id"])


@app.post("/admin/reservations/{reservation_id}/cancel", tags=["admin"])
def admin_cancel(reservation_id: UUID, request: AdminCancellation, admin=Depends(require_admin)):
    return cancel_reservation(reservation_id, admin_id=admin["id"], reason=request.reason)


@app.get("/admin/waitlist", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_waitlist(
    member_id: int | None = Query(None, gt=0),
    status: Literal["queued", "offered", "booked", "withdrawn", "expired"] | None = None,
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    return admin_page(f"""
        SELECT w.*, e.member_id, m.name AS member_name, m.email AS member_email
        FROM ({WAITLIST_QUERY}) w
        JOIN waitlist_entries e ON e.id = w.id
        JOIN members m ON m.id = e.member_id
        WHERE (CAST(:member AS integer) IS NULL OR e.member_id = :member)
          AND (CAST(:status AS text) IS NULL OR w.status = :status)
        ORDER BY CASE w.status WHEN 'offered' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
                 w.created_at DESC, w.id DESC
    """, {"member": member_id, "status": status}, limit, offset)


@app.get("/admin/members", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_members(
    search: str = Query("", max_length=254),
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    return admin_page("""
        SELECT m.id, m.name, m.email, m.role,
            (SELECT count(*) FROM reservations r WHERE r.member_id = m.id
                  AND r.cancelled_at IS NULL AND r.starts_at > CURRENT_TIMESTAMP) AS upcoming_count,
            (SELECT count(*) FROM waitlist_entries e WHERE e.member_id = m.id
                  AND e.status IN ('queued', 'offered')) AS waitlist_count
        FROM members m
        WHERE :search = '' OR strpos(lower(m.name), :search) > 0 OR strpos(lower(m.email), :search) > 0
        ORDER BY lower(m.name), m.id
    """, {"search": search.strip().lower()}, limit, offset)


@app.get("/admin/audit-logs", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_audit_logs(
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    return admin_page("""
        SELECT l.id, l.action, l.reason, l.created_at, l.reservation_id,
            a.name AS admin_name, a.email AS admin_email,
            m.name AS member_name, m.email AS member_email, r.starts_at, r.ends_at
        FROM admin_audit_logs l JOIN members a ON a.id = l.admin_id
        JOIN reservations r ON r.id = l.reservation_id JOIN members m ON m.id = r.member_id
        ORDER BY l.created_at DESC, l.id DESC
    """, {}, limit, offset)
