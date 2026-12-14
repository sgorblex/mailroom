"""Triage signals: the user's own moves, trash, spam reports, stars and Handled marks, noted with
what a filter could match the message on, for filter suggestions; and the user's switches for
learning from their triage and from their agents'.

Revision ID: 202612141000
Revises: 202612111300
Create Date: 2026-12-14 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612141000"
down_revision: str | Sequence[str] | None = "202612111300"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "triage_signal",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("destination", sa.Text(), nullable=True),
        sa.Column("sender", sa.Text(), nullable=False),
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("list_id", sa.Text(), nullable=True),
        sa.Column("message_id", sa.Text(), nullable=True),
        sa.Column("actor", sa.Text(), nullable=False),
        sa.Column("undone", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.CheckConstraint(
            "(action = 'move') = (destination IS NOT NULL)",
            name=op.f("ck_triage_signal_destination"),
        ),
        sa.CheckConstraint(
            "action IN ('move', 'trash', 'junk', 'star', 'handled')",
            name=op.f("ck_triage_signal_action"),
        ),
        sa.CheckConstraint("actor IN ('user', 'agent')", name=op.f("ck_triage_signal_actor")),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_triage_signal_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_triage_signal")),
        schema="app",
    )
    op.create_index(
        "ix_triage_signal_message", "triage_signal", ["user_id", "message_id"], schema="app"
    )
    op.create_index("ix_triage_signal_user_at", "triage_signal", ["user_id", "at"], schema="app")
    for column, default in (("learn_from_triage", sa.true()), ("learn_from_agents", sa.false())):
        op.add_column(
            "user",
            sa.Column(column, sa.Boolean(), server_default=default, nullable=False),
            schema="app",
        )


def downgrade() -> None:
    op.drop_column("user", "learn_from_agents", schema="app")
    op.drop_column("user", "learn_from_triage", schema="app")
    op.drop_index("ix_triage_signal_user_at", table_name="triage_signal", schema="app")
    op.drop_index("ix_triage_signal_message", table_name="triage_signal", schema="app")
    op.drop_table("triage_signal", schema="app")
