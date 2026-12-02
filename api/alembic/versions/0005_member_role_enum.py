from alembic import op

revision = "0005_member_role_enum"
down_revision = "0004_admin"


def upgrade():
    op.execute("CREATE TYPE member_role AS ENUM ('user', 'admin')")
    op.execute("""
        ALTER TABLE members
            ALTER COLUMN role DROP DEFAULT,
            DROP CONSTRAINT members_role_check
    """)
    op.execute("""
        ALTER TABLE members ALTER COLUMN role TYPE member_role
        USING (CASE role WHEN 'member' THEN 'user' ELSE role END)::member_role
    """)
    op.execute("ALTER TABLE members ALTER COLUMN role SET DEFAULT 'user'::member_role")


def downgrade():
    op.execute("ALTER TABLE members ALTER COLUMN role DROP DEFAULT")
    op.execute("""
        ALTER TABLE members ALTER COLUMN role TYPE text
        USING CASE role::text WHEN 'user' THEN 'member' ELSE role::text END
    """)
    op.execute("""
        ALTER TABLE members
            ALTER COLUMN role SET DEFAULT 'member',
            ADD CONSTRAINT members_role_check CHECK (role IN ('member', 'admin'))
    """)
    op.execute("DROP TYPE member_role")
