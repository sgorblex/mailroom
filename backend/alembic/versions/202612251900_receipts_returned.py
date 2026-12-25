"""Which answer a read receipt's request got (``app.receipt_answered.sent``), and the receipts that
came back for the user's own mail (``app.receipt_returned``).

Revision ID: 202612251900
Revises: 202612251500
Create Date: 2026-12-25 19:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612251900"
down_revision: str | Sequence[str] | None = "202612251500"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("receipt_answered", sa.Column("sent", sa.Boolean(), nullable=True), schema="app")
    op.create_table(
        "receipt_returned",
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("message_id_hash", sa.Text(), nullable=False),
        sa.Column("sender", sa.Text(), nullable=False),
        sa.Column("opened", sa.Boolean(), nullable=False),
        sa.Column("received", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_receipt_returned_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "user_id", "account_id", "message_id_hash", "sender", name=op.f("pk_receipt_returned")
        ),
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("receipt_returned", schema="app")
    op.drop_column("receipt_answered", "sent", schema="app")
