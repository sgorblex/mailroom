"""The user's tags (``app.tag``): name, colour and order, and the keyword and Gmail label each is
kept as on the mail server. Nothing on the server changes; the downgrade drops the table, and the
mail keeps its keywords and labels.

Revision ID: 202612161200
Revises: 202612151200
Create Date: 2026-12-16 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612161200"
down_revision: str | Sequence[str] | None = "202612151200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "tag",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("colour", sa.Text(), nullable=False),
        sa.Column("keyword", sa.Text(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "colour IN ('gray', 'blue', 'violet', 'green', 'terracotta', 'rose', 'amber', 'teal')",
            name=op.f("ck_tag_colour"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["app.user.id"], name=op.f("fk_tag_user_id_user"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tag")),
        schema="app",
    )
    op.create_index(
        "uq_tag_user_id_name", "tag", ["user_id", sa.text("lower(name)")], unique=True, schema="app"
    )
    op.create_index(
        "uq_tag_user_id_keyword",
        "tag",
        ["user_id", sa.text("lower(keyword)")],
        unique=True,
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("tag", schema="app")
