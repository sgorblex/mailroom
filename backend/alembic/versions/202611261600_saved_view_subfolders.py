"""A saved search reads its folder's subfolders too, as the search it was saved from did:
``app.saved_view.subfolders``.

Revision ID: 202611261600
Revises: 202611261400
Create Date: 2026-11-26 16:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611261600"
down_revision: str | Sequence[str] | None = "202611261400"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "saved_view",
        sa.Column("subfolders", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )
    op.create_check_constraint(
        op.f("ck_saved_view_subfolders_of_a_search"),
        "saved_view",
        "NOT subfolders OR query IS NOT NULL",
        schema="app",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_saved_view_subfolders_of_a_search"), "saved_view", schema="app", type_="check"
    )
    op.drop_column("saved_view", "subfolders", schema="app")
