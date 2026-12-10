"""Default filters become quick views: each of a user's filter lines one, offered above the folders
and saved views that had it and their default, named by what it asks.

Revision ID: 202612111100
Revises: 202612111000
Create Date: 2026-12-11 11:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612111100"
down_revision: str | Sequence[str] | None = "202612111000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NAMES: Final = {
    "is:unread": "Unread",
    "-is:read": "Unread",
    "is:handled": "Handled",
    "-is:handled": "Not handled",
    "is:flagged": "Starred",
    "has:attachment": "With attachments",
}
_MAX_NAME: Final = 100
_MAX_PLACES: Final = 100


def _name(line: str, taken: set[str]) -> str:
    wanted = _NAMES.get(line, line[:_MAX_NAME])
    name, number = wanted, 1
    while name in taken:
        number += 1
        suffix = f" {number}"
        name = wanted[: _MAX_NAME - len(suffix)] + suffix
    taken.add(name)
    return name


def upgrade() -> None:
    db = op.get_bind()
    filters: dict[int, dict[str, list[sa.Row[tuple[int, str | None, int | None]]]]] = {}
    rows = db.execute(
        sa.text(
            "SELECT user_id, query, account_id, folder, saved_view_id FROM app.default_filter"
            " ORDER BY id"
        )
    )
    for row in rows:
        filters.setdefault(row.user_id, {}).setdefault(row.query, []).append(row)
    for user_id, lines in filters.items():
        kept = db.execute(
            sa.text("SELECT name FROM app.quick_view WHERE user_id = :user"), {"user": user_id}
        )
        taken = set(kept.scalars())
        for position, (line, places) in enumerate(lines.items(), start=len(taken)):
            quick_view = db.execute(
                sa.text(
                    "INSERT INTO app.quick_view (user_id, name, query, everywhere, position)"
                    " VALUES (:user, :name, :query, :everywhere, :position) RETURNING id"
                ),
                {
                    "user": user_id,
                    "name": _name(line, taken),
                    "query": line,
                    # One can be limited to so many lists only.
                    "everywhere": len(places) > _MAX_PLACES,
                    "position": position,
                },
            ).scalar_one()
            for place in places:
                db.execute(
                    sa.text(
                        "INSERT INTO app.quick_view_place"
                        " (user_id, quick_view_id, account_id, folder, saved_view_id, is_default)"
                        " SELECT :user, :quick_view, :account, :folder, :view, NOT EXISTS ("
                        "SELECT FROM app.quick_view_place WHERE user_id = :user AND is_default"
                        " AND (account_id = :account AND folder = :folder"
                        " OR saved_view_id = :view))"
                    ).bindparams(
                        sa.bindparam("account", type_=sa.BigInteger()),
                        sa.bindparam("folder", type_=sa.Text()),
                        sa.bindparam("view", type_=sa.BigInteger()),
                    ),
                    {
                        "user": user_id,
                        "quick_view": quick_view,
                        "account": place.account_id,
                        "folder": place.folder,
                        "view": place.saved_view_id,
                    },
                )
    op.drop_table("default_filter", schema="app")


def downgrade() -> None:
    op.create_table(
        "default_filter",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=True),
        sa.Column("saved_view_id", sa.BigInteger(), nullable=True),
        sa.Column("query", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "(account_id IS NOT NULL AND folder IS NOT NULL AND saved_view_id IS NULL)"
            " OR (account_id IS NULL AND folder IS NULL AND saved_view_id IS NOT NULL)",
            name=op.f("ck_default_filter_folder_or_view"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app.user.id"],
            name=op.f("fk_default_filter_user_id_user"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["saved_view_id"],
            ["app.saved_view.id"],
            name=op.f("fk_default_filter_saved_view_id_saved_view"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_default_filter")),
        sa.UniqueConstraint(
            "user_id", "account_id", "folder", name=op.f("uq_default_filter_user_id")
        ),
        sa.UniqueConstraint("saved_view_id", name=op.f("uq_default_filter_saved_view_id")),
        schema="app",
    )
    # What a list opens with but a filter (an order, a built-in view's default) has no place there.
    op.execute(
        "INSERT INTO app.default_filter (user_id, account_id, folder, saved_view_id, query)"
        " SELECT p.user_id, p.account_id, p.folder, p.saved_view_id, q.query"
        " FROM app.quick_view_place p JOIN app.quick_view q ON q.id = p.quick_view_id"
        " WHERE p.is_default AND p.built_in_view IS NULL AND q.query IS NOT NULL"
    )
    # Those that say no more than that go, so that upgrading again makes no second one.
    op.execute(
        "DELETE FROM app.quick_view q WHERE q.query IS NOT NULL AND NOT q.everywhere"
        " AND NOT q.oldest_first AND q.hidden = '{}' AND NOT EXISTS ("
        "SELECT FROM app.quick_view_place p WHERE p.quick_view_id = q.id"
        " AND (NOT p.is_default OR p.built_in_view IS NOT NULL))"
    )
