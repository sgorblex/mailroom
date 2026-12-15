"""Filter suggestions: the filters proposed from the user's triage signals, and the keys the user
dismissed.

Revision ID: 202612141100
Revises: 202612141000
Create Date: 2026-12-14 11:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612141100"
down_revision: str | Sequence[str] | None = "202612141000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _user(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["user_id"], ["app.user.id"], name=op.f(f"fk_{table}_user_id_user"), ondelete="CASCADE"
    )


def _created(name: str = "created_at") -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "filter_suggestion",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("filter_id", sa.BigInteger(), nullable=True),
        sa.Column("keys", postgresql.JSONB(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("destination", sa.Text(), nullable=True),
        sa.Column("spec", postgresql.JSONB(), nullable=True),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("agree", sa.Integer(), nullable=False),
        sa.Column("disagree", sa.Integer(), nullable=False),
        sa.Column("evidence", postgresql.JSONB(), nullable=False),
        sa.Column("matching_now", sa.Integer(), server_default="0", nullable=False),
        sa.Column("first_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.Text(), server_default="open", nullable=False),
        sa.Column("offered_at", sa.DateTime(timezone=True), nullable=True),
        _created(),
        _created("updated_at"),
        sa.CheckConstraint(
            "kind IN ('new', 'extend', 'disable', 'review')", name=op.f("ck_filter_suggestion_kind")
        ),
        sa.CheckConstraint(
            "status IN ('open', 'accepted')", name=op.f("ck_filter_suggestion_status")
        ),
        _user("filter_suggestion"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_filter_suggestion")),
        sa.UniqueConstraint("user_id", "fingerprint", name=op.f("uq_filter_suggestion_user_id")),
        schema="app",
    )
    op.create_table(
        "suggestion_dismissal",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("key_kind", sa.Text(), nullable=False),
        sa.Column("key_value", sa.Text(), nullable=False),
        sa.Column("action", sa.Text(), nullable=True),
        sa.Column("destination", sa.Text(), nullable=True),
        _created(),
        _user("suggestion_dismissal"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_suggestion_dismissal")),
        schema="app",
    )
    op.create_index(
        op.f("ix_app_suggestion_dismissal_user_id"),
        "suggestion_dismissal",
        ["user_id"],
        schema="app",
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_app_suggestion_dismissal_user_id"), table_name="suggestion_dismissal", schema="app"
    )
    op.drop_table("suggestion_dismissal", schema="app")
    op.drop_table("filter_suggestion", schema="app")
