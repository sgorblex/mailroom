"""A pushed candidate keeps the ref and folder it was pushed as, and when its notification was
cleared (``app.push_candidate.pushed_ref``, ``pushed_folder``, ``cleared_at``): the devices are
told to close it once the message is read, moved or marked Handled.

Revision ID: 202612082020
Revises: 202612082010
Create Date: 2026-12-05 16:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612082020"
down_revision: str | Sequence[str] | None = "202612082010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("push_candidate", sa.Column("pushed_ref", sa.Text(), nullable=True), schema="app")
    op.add_column(
        "push_candidate", sa.Column("pushed_folder", sa.Text(), nullable=True), schema="app"
    )
    op.add_column(
        "push_candidate",
        sa.Column("cleared_at", sa.DateTime(timezone=True), nullable=True),
        schema="app",
    )
    op.create_index(
        "ix_app_push_candidate_shown",
        "push_candidate",
        ["user_id", "account_id"],
        unique=False,
        schema="app",
        postgresql_where=sa.text("pushed_ref IS NOT NULL AND cleared_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_app_push_candidate_shown",
        table_name="push_candidate",
        schema="app",
        postgresql_where=sa.text("pushed_ref IS NOT NULL AND cleared_at IS NULL"),
    )
    op.drop_column("push_candidate", "cleared_at", schema="app")
    op.drop_column("push_candidate", "pushed_folder", schema="app")
    op.drop_column("push_candidate", "pushed_ref", schema="app")
