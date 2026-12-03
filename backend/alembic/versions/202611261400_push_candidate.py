"""New mail the user's devices may be told of (``push_candidate``): where the index's sync (or the
rule folders' check) found it, ids only but for the sender and subject of one off the index,
waiting for the filter runs its arrival woke, then kept a day once decided.

Revision ID: 202611261400
Revises: 202611261200
Create Date: 2026-11-26 14:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611261400"
down_revision: str | Sequence[str] | None = "202611261200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "push_candidate",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("uid_validity", sa.BigInteger(), nullable=False),
        sa.Column("uid", sa.BigInteger(), nullable=False),
        sa.Column("message_id_hash", sa.Text(), nullable=True),
        sa.Column("gm_msgid", sa.BigInteger(), nullable=True),
        sa.Column("received", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "awaited", postgresql.ARRAY(sa.BigInteger()), server_default="{}", nullable=False
        ),
        sa.Column("state", sa.Text(), server_default="waiting", nullable=False),
        sa.Column(
            "arrived_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sender_name", sa.Text(), nullable=True),
        sa.Column("sender_address", sa.Text(), nullable=True),
        sa.Column("subject", sa.Text(), nullable=True),
        sa.CheckConstraint("state IN ('waiting', 'done')", name=op.f("ck_push_candidate_state")),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_push_candidate_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_push_candidate")),
        schema="app",
    )
    op.create_index(
        "ix_app_push_candidate_waiting",
        "push_candidate",
        ["user_id", "account_id"],
        schema="app",
        postgresql_where=sa.text("state = 'waiting'"),
    )
    op.create_index(
        "ix_app_push_candidate_message_id_hash",
        "push_candidate",
        ["user_id", "account_id", "message_id_hash"],
        schema="app",
    )
    op.create_index(
        "ix_app_push_candidate_gm_msgid",
        "push_candidate",
        ["user_id", "account_id", "gm_msgid"],
        schema="app",
        postgresql_where=sa.text("gm_msgid IS NOT NULL"),
    )
    op.create_index(
        op.f("ix_app_push_candidate_arrived_at"), "push_candidate", ["arrived_at"], schema="app"
    )


def downgrade() -> None:
    op.drop_table("push_candidate", schema="app")
