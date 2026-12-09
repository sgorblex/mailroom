"""A push candidate found off the index keeps its preview (``app.push_candidate.preview``), as it
keeps its sender and subject: the start of its text, which its push shows.

Revision ID: 202612082000
Revises: 202612081800
Create Date: 2026-12-05 14:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612082000"
down_revision: str | Sequence[str] | None = "202612081800"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("push_candidate", sa.Column("preview", sa.Text(), nullable=True), schema="app")


def downgrade() -> None:
    op.drop_column("push_candidate", "preview", schema="app")
