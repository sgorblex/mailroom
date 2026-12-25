"""Each session keeps the time zone its device is in (``app.user_session.time_zone``, an IANA
name), as the web tells it, and when it last did (``time_zone_at``): the device in use.
``user.time_zone`` stays, as the user's home zone.

Revision ID: 202612251100
Revises: 202612161200
Create Date: 2026-12-25 11:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612251100"
down_revision: str | Sequence[str] | None = "202612161200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user_session", sa.Column("time_zone", sa.String(64), nullable=True), schema="app"
    )
    op.add_column(
        "user_session",
        sa.Column("time_zone_at", sa.DateTime(timezone=True), nullable=True),
        schema="app",
    )


def downgrade() -> None:
    op.drop_column("user_session", "time_zone_at", schema="app")
    op.drop_column("user_session", "time_zone", schema="app")
