"""The buttons a user's new-mail notifications offer, in order (``app.user.notification_actions``):
*Archive* and *Mark read*, as they were before the choice.

Revision ID: 202612082010
Revises: 202612082000
Create Date: 2026-12-05 15:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612082010"
down_revision: str | Sequence[str] | None = "202612082000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column(
            "notification_actions",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{archive,read}'"),
            nullable=False,
        ),
        schema="app",
    )


def downgrade() -> None:
    op.drop_column("user", "notification_actions", schema="app")
