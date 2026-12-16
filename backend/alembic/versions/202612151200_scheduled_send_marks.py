"""A held send keeps its draft's Message-ID and the key of the conversation it answers, so the
message list can mark the draft's row and that conversation's row with its send time. Rows held
before keep neither: they mark nothing.

Revision ID: 202612151200
Revises: 202612150900
Create Date: 2026-12-15 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612151200"
down_revision: str | Sequence[str] | None = "202612150900"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scheduled_send", sa.Column("message_id", sa.Text(), nullable=True), schema="app")
    op.add_column("scheduled_send", sa.Column("thread_key", sa.Text(), nullable=True), schema="app")


def downgrade() -> None:
    op.drop_column("scheduled_send", "thread_key", schema="app")
    op.drop_column("scheduled_send", "message_id", schema="app")
