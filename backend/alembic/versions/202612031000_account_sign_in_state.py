"""Sign-ins through a mail provider under way (``app.account_sign_in_state``): each from its start
to the provider's callback, single use, for ten minutes at most.

Revision ID: 202612031000
Revises: 202612021000
Create Date: 2026-12-03 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612031000"
down_revision: str | Sequence[str] | None = "202612021000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "account_sign_in_state",
        sa.Column("state_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("code_verifier", sa.Text(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("draft", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_account_sign_in_state_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("state_hash", name=op.f("pk_account_sign_in_state")),
        schema="app",
    )
    op.create_index(
        op.f("ix_app_account_sign_in_state_user_id"),
        "account_sign_in_state",
        ["user_id"],
        unique=False,
        schema="app",
    )
    op.create_index(
        op.f("ix_app_account_sign_in_state_expires_at"),
        "account_sign_in_state",
        ["expires_at"],
        unique=False,
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("account_sign_in_state", schema="app")
