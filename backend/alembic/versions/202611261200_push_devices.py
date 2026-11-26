"""Web Push: the instance's VAPID key pair (``push_key``, one row, its private part sealed) and
each user's devices (``push_subscription``), which go with the session that subscribed them.

Revision ID: 202611261200
Revises: 202611261000
Create Date: 2026-11-26 12:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611261200"
down_revision: str | Sequence[str] | None = "202611261000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "push_key",
        sa.Column("id", sa.SmallInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column("public_key", sa.LargeBinary(), nullable=False),
        sa.Column("private_key_sealed", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("id = 1", name=op.f("ck_push_key_single")),
        sa.CheckConstraint("octet_length(public_key) = 65", name=op.f("ck_push_key_public_key")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_push_key")),
        schema="app",
    )
    op.create_table(
        "push_subscription",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("session_id", sa.BigInteger(), nullable=False),
        sa.Column("endpoint", sa.String(length=2048), nullable=False),
        sa.Column("p256dh", sa.LargeBinary(), nullable=False),
        sa.Column("auth", sa.LargeBinary(), nullable=False),
        sa.Column("label", sa.String(length=64), nullable=True),
        sa.Column("hide_content", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("last_ok_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=64), nullable=True),
        sa.Column("last_error_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("octet_length(p256dh) = 65", name=op.f("ck_push_subscription_p256dh")),
        sa.CheckConstraint("octet_length(auth) = 16", name=op.f("ck_push_subscription_auth")),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_push_subscription_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["app.user_session.id"],
            name=op.f("fk_push_subscription_session_id_user_session"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_push_subscription")),
        sa.UniqueConstraint("endpoint", name=op.f("uq_push_subscription_endpoint")),
        schema="app",
    )
    op.create_index(
        op.f("ix_app_push_subscription_user_id"), "push_subscription", ["user_id"], schema="app"
    )
    op.create_index(
        op.f("ix_app_push_subscription_session_id"),
        "push_subscription",
        ["session_id"],
        schema="app",
    )


def downgrade() -> None:
    op.drop_table("push_subscription", schema="app")
    op.drop_table("push_key", schema="app")
