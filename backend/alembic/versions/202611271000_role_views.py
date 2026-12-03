"""The built-in views by folder role: each index folder's role (``mail_index_folder.role``, set
on the account's next index turn from its folder listing) and which built-in views the user shows
in the sidebar (``user.shown_views``, *All inboxes* alone by default).

Revision ID: 202611271000
Revises: 202611261600
Create Date: 2026-11-27 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611271000"
down_revision: str | Sequence[str] | None = "202611261600"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mail_index_folder", sa.Column("role", sa.Text(), nullable=True), schema="app")
    op.add_column(
        "user",
        sa.Column(
            "shown_views",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{all_inboxes}'"),
            nullable=False,
        ),
        schema="app",
    )


def downgrade() -> None:
    op.drop_column("user", "shown_views", schema="app")
    op.drop_column("mail_index_folder", "role", schema="app")
