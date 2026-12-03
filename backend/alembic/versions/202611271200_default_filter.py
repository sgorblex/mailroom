"""Default filters: a folder's or a saved view's search line the web client applies whenever that
list opens (``app.default_filter``), one per folder of an account or per view, each the user's.

Revision ID: 202611271200
Revises: 202611271000
Create Date: 2026-11-27 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611271200"
down_revision: str | Sequence[str] | None = "202611271000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "default_filter",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=True),
        sa.Column("saved_view_id", sa.BigInteger(), nullable=True),
        sa.Column("query", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "(account_id IS NOT NULL AND folder IS NOT NULL AND saved_view_id IS NULL)"
            " OR (account_id IS NULL AND folder IS NULL AND saved_view_id IS NOT NULL)",
            name=op.f("ck_default_filter_folder_or_view"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_default_filter_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["saved_view_id"],
            ["app.saved_view.id"],
            name=op.f("fk_default_filter_saved_view_id_saved_view"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_default_filter")),
        sa.UniqueConstraint(
            "user_id", "account_id", "folder", name=op.f("uq_default_filter_user_id")
        ),
        sa.UniqueConstraint("saved_view_id", name=op.f("uq_default_filter_saved_view_id")),
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("default_filter", schema="app")
