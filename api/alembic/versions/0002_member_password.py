from alembic import op
from sqlalchemy import Column, Text

revision = "0002_member_password"
down_revision = "0001_booking"


def upgrade():
    op.add_column("members", Column("password_hash", Text(), nullable=True))


def downgrade():
    op.drop_column("members", "password_hash")
