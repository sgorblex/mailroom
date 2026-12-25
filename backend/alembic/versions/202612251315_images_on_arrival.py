"""Remote images fetched as mail arrives: ``user.images_on_arrival`` (whose mail; the senders whose
images the user always shows by default) and ``app.remote_image_copy``.

Revision ID: 202612251315
Revises: 202612251200
Create Date: 2026-12-25 13:15:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612251315"
down_revision: str | Sequence[str] | None = "202612251200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column(
            "images_on_arrival", sa.Text(), server_default=sa.text("'trusted'"), nullable=False
        ),
        schema="app",
    )
    op.create_check_constraint(
        op.f("ck_user_images_on_arrival"),
        "user",
        "images_on_arrival IN ('off', 'trusted', 'everyone')",
        schema="app",
    )
    op.create_table(
        "remote_image_copy",
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("url_hash", sa.LargeBinary(), nullable=False),
        sa.Column("url", sa.Text(), nullable=True),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("problem", sa.Text(), nullable=True),
        sa.Column("content_type", sa.Text(), nullable=True),
        sa.Column("content", sa.LargeBinary(), nullable=True),
        sa.Column("size", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("kept_until", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "(url IS NULL) = (due_at IS NULL)", name=op.f("ck_remote_image_copy_waiting")
        ),
        sa.CheckConstraint(
            "(content IS NULL) = (content_type IS NULL)",
            name=op.f("ck_remote_image_copy_content"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_remote_image_copy_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "url_hash", name=op.f("pk_remote_image_copy")),
        schema="app",
    )
    op.create_index(
        "ix_remote_image_copy_due_at",
        "remote_image_copy",
        ["due_at"],
        schema="app",
        postgresql_where=sa.text("due_at IS NOT NULL"),
    )
    op.create_index(
        op.f("ix_app_remote_image_copy_kept_until"),
        "remote_image_copy",
        ["kept_until"],
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("remote_image_copy", schema="app")
    op.drop_constraint(op.f("ck_user_images_on_arrival"), "user", schema="app")
    op.drop_column("user", "images_on_arrival", schema="app")
