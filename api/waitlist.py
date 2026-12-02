import logging
import os
from datetime import timedelta
from time import sleep
from uuid import uuid4

from sqlalchemy import create_engine, text


logger = logging.getLogger(__name__)
HOLD_DURATION = timedelta(minutes=10)
SWEEP_SECONDS = 5


def lock_floor(connection):
    # All booking and waitlist writers share this transaction-scoped lock.
    connection.execute(text("SELECT pg_advisory_xact_lock(41401, 1)"))


def database_now(connection):
    return connection.execute(text("SELECT clock_timestamp()")).scalar_one()


def free_desk(connection, start, end):
    return connection.execute(text("""
        SELECT d.id FROM desks d
        WHERE NOT EXISTS (
            SELECT 1 FROM desk_allocations a
            WHERE a.desk_id = d.id AND a.released_at IS NULL
            AND a.reserved_period && tstzrange(:start, :end, '[)')
        )
        ORDER BY d.id LIMIT 1
    """), {"start": start, "end": end}).scalar_one_or_none()


def close_offer(connection, offer_id, entry_id, offer_status, entry_status, now):
    connection.execute(text("""
        UPDATE desk_allocations SET released_at = :now
        WHERE offer_id = :offer AND released_at IS NULL
    """), {"offer": offer_id, "now": now})
    connection.execute(text("UPDATE waitlist_offers SET status = :status WHERE id = :id"),
                       {"status": offer_status, "id": offer_id})
    connection.execute(text("UPDATE waitlist_entries SET status = :status WHERE id = :id"),
                       {"status": entry_status, "id": entry_id})


def promote(connection):
    """Sweep and allocate available desks while the caller holds the floor lock."""
    now = database_now(connection)
    expired = connection.execute(text("""
        SELECT id, entry_id FROM waitlist_offers
        WHERE status = 'active' AND expires_at <= :now
    """), {"now": now}).all()
    for offer_id, entry_id in expired:
        close_offer(connection, offer_id, entry_id, "expired", "expired", now)
    connection.execute(text("""
        UPDATE waitlist_entries SET status = 'expired'
        WHERE status = 'queued' AND starts_at <= :now
    """), {"now": now})

    queued = connection.execute(text("""
        SELECT id, starts_at, ends_at FROM waitlist_entries
        WHERE status = 'queued' ORDER BY created_at, id
    """)).all()
    for entry_id, start, end in queued:
        desk_id = free_desk(connection, start, end)
        if desk_id is None:
            continue
        issued = database_now(connection)
        if start <= issued:
            connection.execute(text("UPDATE waitlist_entries SET status = 'expired' WHERE id = :id"),
                               {"id": entry_id})
            continue
        params = {"id": uuid4(), "entry": entry_id, "desk": desk_id, "start": start, "end": end,
                  "issued": issued, "expires": min(start, issued + HOLD_DURATION)}
        connection.execute(text("""
            INSERT INTO waitlist_offers (id, entry_id, desk_id, issued_at, expires_at)
            VALUES (:id, :entry, :desk, :issued, :expires)
        """), params)
        connection.execute(text("""
            INSERT INTO desk_allocations (offer_id, desk_id, reserved_period)
            VALUES (:id, :desk, tstzrange(:start, :end, '[)'))
        """), params)
        connection.execute(text("UPDATE waitlist_entries SET status = 'offered' WHERE id = :entry"), params)


def run_once(engine):
    with engine.begin() as connection:
        lock_floor(connection)
        promote(connection)


def main():
    logging.basicConfig(level=logging.INFO)
    engine = create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)
    logger.info("Waitlist worker started (sweep every %s seconds)", SWEEP_SECONDS)
    try:
        while True:
            try:
                run_once(engine)
            except Exception:
                logger.exception("Waitlist sweep failed. Retrying on the next interval.")
            sleep(SWEEP_SECONDS)
    except KeyboardInterrupt:
        logger.info("Waitlist worker stopped")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
