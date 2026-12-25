"""Whether the user's shown remote images load through the image proxy (``user.image_proxy``, on
by default, as until now for everyone).

Revision ID: 202612251200
Revises: 202612251100
Create Date: 2026-12-25 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612251200"
down_revision: str | Sequence[str] | None = "202612251100"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column("image_proxy", sa.Boolean(), server_default=sa.true(), nullable=False),
        schema="app",
    )


def downgrade() -> None:
    op.drop_column("user", "image_proxy", schema="app")
