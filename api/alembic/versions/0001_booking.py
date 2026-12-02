from alembic import op

revision = "0001_booking"
down_revision = None


def upgrade():
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.execute("""
        CREATE TABLE members (
            id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            email text NOT NULL UNIQUE,
            name text NOT NULL
        )
    """)
    op.execute("""
        CREATE TABLE desks (
            id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            label text NOT NULL UNIQUE,
            grid_row integer NOT NULL,
            grid_column integer NOT NULL,
            UNIQUE (grid_row, grid_column)
        )
    """)
    op.execute("""
        CREATE TABLE reservations (
            id uuid PRIMARY KEY,
            member_id integer NOT NULL REFERENCES members(id),
            starts_at timestamptz NOT NULL,
            ends_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            cancelled_at timestamptz,
            CHECK (starts_at < ends_at)
        )
    """)
    op.execute("CREATE INDEX reservations_member_start ON reservations (member_id, starts_at DESC)")
    op.execute("""
        CREATE TABLE desk_allocations (
            reservation_id uuid NOT NULL REFERENCES reservations(id),
            desk_id integer NOT NULL REFERENCES desks(id),
            reserved_period tstzrange NOT NULL,
            released_at timestamptz,
            PRIMARY KEY (reservation_id, desk_id),
            CHECK (NOT isempty(reserved_period)),
            CONSTRAINT desk_allocations_no_overlap
                EXCLUDE USING gist (desk_id WITH =, reserved_period WITH &&)
                WHERE (released_at IS NULL)
        )
    """)
    op.execute("""
        INSERT INTO members (email, name) VALUES
        ('mia@example.test', 'Mia Chen'), ('noah@example.test', 'Noah Patel')
    """)
    op.execute("""
        INSERT INTO desks (label, grid_row, grid_column)
        SELECT 'D-' || lpad(n::text, 2, '0'),
            ((n - 1) / 12) * 2 + ((n - 1) % 6) / 3 + 1,
            (((n - 1) / 6) % 2) * 3 + (n - 1) % 3 + 1
        FROM generate_series(1, 24) AS n ORDER BY n
    """)


def downgrade():
    for table in ("desk_allocations", "reservations", "desks", "members"):
        op.drop_table(table)
