"""The texts a user keeps to put in the messages they write.

Revision ID: 202612311000
Revises: 202612251900
Create Date: 2026-12-31 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612311000"
down_revision: str | Sequence[str] | None = "202612251900"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "saved_text",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("html", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_saved_text_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_saved_text")),
        schema="app",
    )
    op.create_index(
        "uq_saved_text_user_id_name",
        "saved_text",
        ["user_id", sa.text("lower(name)")],
        unique=True,
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("saved_text", schema="app")
