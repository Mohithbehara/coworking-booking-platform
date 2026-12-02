from alembic import op

revision = "0003_waitlist"
down_revision = "0002_member_password"


def upgrade():
    op.execute("""
        CREATE TABLE waitlist_entries (
            id uuid PRIMARY KEY,
            member_id integer NOT NULL REFERENCES members(id),
            starts_at timestamptz NOT NULL,
            ends_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            status text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'offered', 'booked', 'withdrawn', 'expired')),
            CHECK (starts_at < ends_at)
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX waitlist_active_member_slot
        ON waitlist_entries (member_id, starts_at, ends_at)
        WHERE status IN ('queued', 'offered')
    """)
    op.execute("""
        CREATE INDEX waitlist_queue_order ON waitlist_entries (created_at, id)
        WHERE status = 'queued'
    """)
    op.execute("""
        CREATE TABLE waitlist_offers (
            id uuid PRIMARY KEY,
            entry_id uuid NOT NULL REFERENCES waitlist_entries(id),
            desk_id integer NOT NULL REFERENCES desks(id),
            issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            expires_at timestamptz NOT NULL,
            status text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'accepted', 'declined', 'expired')),
            reservation_id uuid UNIQUE REFERENCES reservations(id),
            CHECK ((status = 'accepted') = (reservation_id IS NOT NULL))
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX waitlist_active_offer
        ON waitlist_offers (entry_id) WHERE status = 'active'
    """)
    op.execute("""
        CREATE INDEX waitlist_offer_expiry
        ON waitlist_offers (expires_at) WHERE status = 'active'
    """)
    op.execute("""
        ALTER TABLE desk_allocations
            DROP CONSTRAINT desk_allocations_pkey,
            ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            ALTER COLUMN reservation_id DROP NOT NULL,
            ADD COLUMN offer_id uuid UNIQUE REFERENCES waitlist_offers(id),
            ADD CONSTRAINT desk_allocations_reservation_desk UNIQUE (reservation_id, desk_id),
            ADD CONSTRAINT desk_allocations_one_owner
                CHECK (num_nonnulls(reservation_id, offer_id) = 1)
    """)


def downgrade():
    op.execute("DELETE FROM desk_allocations WHERE offer_id IS NOT NULL")
    op.execute("""
        ALTER TABLE desk_allocations
            DROP CONSTRAINT desk_allocations_one_owner,
            DROP CONSTRAINT desk_allocations_reservation_desk,
            DROP CONSTRAINT desk_allocations_pkey,
            DROP COLUMN offer_id,
            DROP COLUMN id,
            ALTER COLUMN reservation_id SET NOT NULL,
            ADD PRIMARY KEY (reservation_id, desk_id)
    """)
    op.drop_table("waitlist_offers")
    op.drop_table("waitlist_entries")
