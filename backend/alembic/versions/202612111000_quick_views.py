"""Quick views: the user's named ways of looking at a list (a filter, an order, the parts its rows
show), with the lists each is offered above or the default of.

Revision ID: 202612111000
Revises: 202612101000
Create Date: 2026-12-11 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612111000"
down_revision: str | Sequence[str] | None = "202612101000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "quick_view",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("query", sa.Text(), nullable=True),
        sa.Column("oldest_first", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column(
            "hidden", postgresql.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False
        ),
        sa.Column("everywhere", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_quick_view_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_quick_view")),
        sa.UniqueConstraint("user_id", "name", name=op.f("uq_quick_view_user_id")),
        schema="app",
    )
    op.create_table(
        "quick_view_place",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("quick_view_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=True),
        sa.Column("saved_view_id", sa.BigInteger(), nullable=True),
        sa.Column("built_in_view", sa.Text(), nullable=True),
        sa.Column("is_default", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.CheckConstraint(
            "(account_id IS NULL) = (folder IS NULL)"
            " AND num_nonnulls(folder, saved_view_id, built_in_view) = 1",
            name=op.f("ck_quick_view_place_one_place"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_quick_view_place_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["quick_view_id"],
            ["app.quick_view.id"],
            name=op.f("fk_quick_view_place_quick_view_id_quick_view"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["saved_view_id"],
            ["app.saved_view.id"],
            name=op.f("fk_quick_view_place_saved_view_id_saved_view"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_quick_view_place")),
        sa.UniqueConstraint(
            "quick_view_id", "account_id", "folder", name="uq_quick_view_place_folder"
        ),
        sa.UniqueConstraint(
            "quick_view_id", "saved_view_id", name="uq_quick_view_place_saved_view"
        ),
        sa.UniqueConstraint(
            "quick_view_id", "built_in_view", name="uq_quick_view_place_built_in_view"
        ),
        schema="app",
    )
    # One default a list.
    for name, columns, of in (
        ("folder", ["user_id", "account_id", "folder"], "folder"),
        ("saved_view", ["saved_view_id"], "saved_view_id"),
        ("built_in_view", ["user_id", "built_in_view"], "built_in_view"),
    ):
        op.create_index(
            f"uq_quick_view_place_default_{name}",
            "quick_view_place",
            columns,
            unique=True,
            schema="app",
            postgresql_where=sa.text(f"is_default AND {of} IS NOT NULL"),
        )


def downgrade() -> None:
    op.drop_table("quick_view_place", schema="app")
    op.drop_table("quick_view", schema="app")
