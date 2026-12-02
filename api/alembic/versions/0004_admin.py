from alembic import op

revision = "0004_admin"
down_revision = "0003_waitlist"


def upgrade():
    op.execute("""
        ALTER TABLE members ADD COLUMN role text NOT NULL DEFAULT 'member'
            CHECK (role IN ('member', 'admin'))
    """)
    op.execute("""
        CREATE TABLE admin_audit_logs (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            admin_id integer NOT NULL REFERENCES members(id),
            reservation_id uuid NOT NULL REFERENCES reservations(id),
            action text NOT NULL CHECK (action IN ('reservation_created', 'reservation_cancelled')),
            reason text,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            CHECK (
                (action = 'reservation_created' AND reason IS NULL)
                OR (action = 'reservation_cancelled' AND reason IS NOT NULL
                    AND length(btrim(reason)) BETWEEN 1 AND 500)
            )
        )
    """)
    op.execute("CREATE INDEX admin_audit_latest ON admin_audit_logs (created_at DESC, id DESC)")


def downgrade():
    op.drop_table("admin_audit_logs")
    op.drop_column("members", "role")
