"""Rule sets on chosen folders of any accounts (``app.rule_set_folder``), and the folder a run of
one acted on (``app.filter_run.folder``).

Revision ID: 202612051500
Revises: 202612031000
Create Date: 2026-12-05 15:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612051500"
down_revision: str | Sequence[str] | None = "202612031000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "rule_set_folder",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("rule_set_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("folder", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.CheckConstraint("cardinality(folder) > 0", name=op.f("ck_rule_set_folder_folder_named")),
        sa.ForeignKeyConstraint(
            ["rule_set_id"],
            ["app.rule_set.id"],
            name=op.f("fk_rule_set_folder_rule_set_id_rule_set"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_rule_set_folder")),
        sa.UniqueConstraint(
            "rule_set_id",
            "account_id",
            "folder",
            name=op.f("uq_rule_set_folder_rule_set_id"),
        ),
        schema="app",
    )
    op.create_index(
        op.f("ix_app_rule_set_folder_account"),
        "rule_set_folder",
        ["account_id", "folder"],
        unique=False,
        schema="app",
    )
    op.add_column(
        "filter_run", sa.Column("folder", postgresql.ARRAY(sa.Text()), nullable=True), schema="app"
    )


def downgrade() -> None:
    # Rule sets on chosen folders (for all accounts, no folder of their own) go with their folders:
    # the code before them would run them as rule sets for all accounts on an empty path.
    op.execute("DELETE FROM app.rule_set WHERE account_id IS NULL AND cardinality(folder) = 0")
    op.drop_column("filter_run", "folder", schema="app")
    op.drop_index(
        op.f("ix_app_rule_set_folder_account"), table_name="rule_set_folder", schema="app"
    )
    op.drop_table("rule_set_folder", schema="app")
