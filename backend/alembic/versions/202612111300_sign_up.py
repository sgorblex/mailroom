"""Sign-up through the identity provider: a user it created has no password until an admin sets
one, and the provider's sign-ins of a removed user are kept blocked, so that they do not sign up
again.

Revision ID: 202612111300
Revises: 202612111200
Create Date: 2026-12-11 13:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612111300"
down_revision: str | Sequence[str] | None = "202612111200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "user", "password_hash", existing_type=sa.String(255), nullable=True, schema="app"
    )
    op.create_table(
        "blocked_sign_in",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("issuer", sa.Text(), nullable=False),
        sa.Column("subject", sa.Text(), nullable=False),
        sa.Column("username", sa.String(64), nullable=False),
        sa.Column(
            "blocked_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_blocked_sign_in")),
        sa.UniqueConstraint("issuer", "subject", name=op.f("uq_blocked_sign_in_issuer")),
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("blocked_sign_in", schema="app")
    # No password matches this: they sign in through the provider, or an admin sets one.
    op.execute("UPDATE app.\"user\" SET password_hash = '!' WHERE password_hash IS NULL")
    op.alter_column(
        "user", "password_hash", existing_type=sa.String(255), nullable=False, schema="app"
    )
