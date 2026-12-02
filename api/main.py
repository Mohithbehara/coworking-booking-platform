import hmac
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import Cookie, Depends, FastAPI, HTTPException, Response
from itsdangerous import BadSignature, URLSafeTimedSerializer
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError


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
    password: str


class ReservationRequest(BaseModel):
    start: datetime
    duration: int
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


@app.post("/session")
def login(credentials: Credentials, response: Response):
    email = credentials.email.strip().lower()
    expected = demo_passwords.get(email)
    valid = hmac.compare_digest(credentials.password.encode(), (expected or "").encode())
    if not expected or not valid:
        raise HTTPException(401, "Email or password is incorrect.")
    with engine.connect() as connection:
        member = dict(connection.execute(text(
            "SELECT id, email, name FROM members WHERE email = :email"
        ), {"email": email}).mappings().one())
    response.set_cookie("cowork_session", signer.dumps(member), max_age=session_age,
                        httponly=True, secure=secure_cookie, samesite="lax")
    return member


@app.get("/session")
def get_session(member=Depends(member_session)):
    return {"member": member, "timezone": location.key, "durations": durations}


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
    interval = booking_interval(request.start, request.duration)
    desk_ids = sorted(set(request.desk_ids))
    if len(desk_ids) != len(request.desk_ids):
        raise HTTPException(422, "Select each desk only once.")
    params = {**interval, "id": uuid4(), "member": member["id"]}
    try:
        with engine.begin() as connection:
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
            result = reservation_payload(connection, params["id"], member["id"])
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
    params = {"id": reservation_id, "member": member["id"]}
    with engine.begin() as connection:
        row = connection.execute(text("""
            SELECT starts_at, cancelled_at FROM reservations
            WHERE id = :id AND member_id = :member FOR UPDATE
        """), params).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "Reservation not found.")
        if row["cancelled_at"] is None:
            now = datetime.now(UTC)
            if row["starts_at"] <= now:
                raise HTTPException(409, "This reservation has already started.")
            connection.execute(text(
                "UPDATE reservations SET cancelled_at = :now WHERE id = :id"
            ), {**params, "now": now})
            connection.execute(text(
                "UPDATE desk_allocations SET released_at = :now WHERE reservation_id = :id AND released_at IS NULL"
            ), {**params, "now": now})
        return reservation_payload(connection, reservation_id, member["id"])
