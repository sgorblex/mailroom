"""What started a run, for its history: ``filter_run.cause``. Past runs get what their trigger and
depth tell: ``schedule``, ``rule_set`` for one another run woke, ``arrival`` for the other
automatic ones; a past Run now or dry run stays null, as who asked for it is not known. And
``rule_set.schedule_kept``: the user declined the offer to switch a scheduled rule set to automatic.

Revision ID: 202611261000
Revises: 202611252000
Create Date: 2026-11-26 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611261000"
down_revision: str | Sequence[str] | None = "202611252000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("filter_run", sa.Column("cause", sa.Text(), nullable=True), schema="app")
    op.execute(
        "UPDATE app.filter_run SET cause = CASE"
        " WHEN trigger = 'scheduled' THEN 'schedule'"
        " WHEN trigger IN ('automatic', 'new_mail') AND depth > 0 THEN 'rule_set'"
        " WHEN trigger IN ('automatic', 'new_mail') THEN 'arrival' END"
    )
    op.create_check_constraint(
        op.f("ck_filter_run_cause"),
        "filter_run",
        "cause IN ('arrival', 'mark', 'rule_set', 'schedule', 'user', 'agent')",
        schema="app",
    )
    op.add_column(
        "rule_set",
        sa.Column("schedule_kept", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )


def downgrade() -> None:
    op.drop_column("rule_set", "schedule_kept", schema="app")
    op.drop_column("filter_run", "cause", schema="app")
