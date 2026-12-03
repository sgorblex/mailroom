"""What woke a run: the run whose actions did (``woken_by``, null for anything else, or once that
run is gone), how many runs came before it in that chain (``depth``), and whether the chain was
stopped at it (``chain_stopped``). Past runs were woken by none. And ``own_change``: what Mailroom
itself changed in a folder, kept a short while for the index's sync.

Revision ID: 202611251800
Revises: 202611251400
Create Date: 2026-11-25 18:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611251800"
down_revision: str | Sequence[str] | None = "202611251400"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("filter_run", sa.Column("woken_by", sa.BigInteger(), nullable=True), schema="app")
    op.add_column(
        "filter_run",
        sa.Column("depth", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        schema="app",
    )
    op.add_column(
        "filter_run",
        sa.Column("chain_stopped", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )
    op.create_foreign_key(
        op.f("fk_filter_run_woken_by_filter_run"),
        "filter_run",
        "filter_run",
        ["woken_by"],
        ["id"],
        source_schema="app",
        referent_schema="app",
        ondelete="SET NULL",
    )
    op.create_index(
        op.f("ix_app_filter_run_woken_by"), "filter_run", ["woken_by"], unique=False, schema="app"
    )
    empty = sa.text("'{}'")
    op.create_table(
        "own_change",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("run_id", sa.BigInteger(), nullable=True),
        sa.Column("rule_set_id", sa.BigInteger(), nullable=True),
        sa.Column("depth", sa.SmallInteger(), nullable=True),
        sa.Column("uid_validity", sa.BigInteger(), nullable=True),
        sa.Column("uids", ARRAY(sa.BigInteger()), server_default=empty, nullable=False),
        sa.Column("message_ids", ARRAY(sa.Text()), server_default=empty, nullable=False),
        sa.Column("arrivals", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("marked", ARRAY(sa.Text()), server_default=empty, nullable=False),
        sa.Column("cleared", ARRAY(sa.Text()), server_default=empty, nullable=False),
        sa.Column("marked_uids", ARRAY(sa.BigInteger()), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_own_change_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_own_change")),
        schema="app",
    )
    op.create_index(
        "ix_app_own_change_folder",
        "own_change",
        ["user_id", "account_id", "folder"],
        unique=False,
        schema="app",
    )
    op.create_index(
        op.f("ix_app_own_change_expires_at"),
        "own_change",
        ["expires_at"],
        unique=False,
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("own_change", schema="app")
    op.drop_index(op.f("ix_app_filter_run_woken_by"), table_name="filter_run", schema="app")
    op.drop_constraint(
        op.f("fk_filter_run_woken_by_filter_run"), "filter_run", schema="app", type_="foreignkey"
    )
    op.drop_column("filter_run", "chain_stopped", schema="app")
    op.drop_column("filter_run", "depth", schema="app")
    op.drop_column("filter_run", "woken_by", schema="app")
