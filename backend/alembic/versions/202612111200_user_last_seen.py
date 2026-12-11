"""When each user last reached the app from a browser, kept past the end of their sessions; taken
from their sessions there are.

Revision ID: 202612111200
Revises: 202612111100
Create Date: 2026-12-11 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612111200"
down_revision: str | Sequence[str] | None = "202612111100"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user", sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True), schema="app"
    )
    op.execute(
        'UPDATE app."user" SET last_seen_at = seen.at FROM (SELECT user_id, max(last_seen_at) AS at'
        ' FROM app.user_session GROUP BY user_id) AS seen WHERE seen.user_id = "user".id'
    )


def downgrade() -> None:
    op.drop_column("user", "last_seen_at", schema="app")
