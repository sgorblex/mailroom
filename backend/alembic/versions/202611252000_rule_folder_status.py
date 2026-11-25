"""What the last check of each folder of ``automatic`` rule sets off the mail index read of it:
``rule_folder_status``, by user, account and folder. Empty at first: a folder's first check wakes
its rule sets as mail arriving. And ``own_change.left``: messages were moved out of the folder;
``transfer_ledger.message_id_hash``: a snoozed message's, for its return on Gmail.

Revision ID: 202611252000
Revises: 202611251800
Create Date: 2026-11-25 20:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611252000"
down_revision: str | Sequence[str] | None = "202611251800"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "transfer_ledger", sa.Column("message_id_hash", sa.Text(), nullable=True), schema="app"
    )
    op.add_column(
        "own_change",
        sa.Column("left", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )
    op.create_table(
        "rule_folder_status",
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("folder", sa.Text(), nullable=False),
        sa.Column("uid_validity", sa.BigInteger(), nullable=False),
        sa.Column("uid_next", sa.BigInteger(), nullable=False),
        sa.Column("highest_modseq", sa.BigInteger(), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_rule_folder_status_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "user_id", "account_id", "folder", name=op.f("pk_rule_folder_status")
        ),
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("rule_folder_status", schema="app")
    op.drop_column("own_change", "left", schema="app")
    op.drop_column("transfer_ledger", "message_id_hash", schema="app")
