"""A saved view may keep folders and a search together, the search read in those folders only:
``app.saved_view``'s check asks for at least one of ``sources`` and ``query``, no longer exactly
one.

The downgrade deletes the views keeping both (their default filters go with them) and closes up
the rest's positions. Dropping either half instead would leave a view listing more mail than it
was made for (its folders' every message, or its search over INBOX of every account) under the
same name: a view gone is plainer than one that silently changed.

Revision ID: 202612021000
Revises: 202611271200
Create Date: 2026-12-02 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612021000"
down_revision: str | Sequence[str] | None = "202611271200"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        op.f("ck_saved_view_sources_or_query"), "saved_view", schema="app", type_="check"
    )
    op.create_check_constraint(
        op.f("ck_saved_view_sources_or_query_given"),
        "saved_view",
        "sources IS NOT NULL OR query IS NOT NULL",
        schema="app",
    )


def downgrade() -> None:
    op.execute("DELETE FROM app.saved_view WHERE sources IS NOT NULL AND query IS NOT NULL")
    op.execute(
        "UPDATE app.saved_view AS kept SET position = ranked.position"
        " FROM (SELECT id, row_number() OVER"
        " (PARTITION BY user_id ORDER BY position, id) - 1 AS position"
        " FROM app.saved_view) AS ranked"
        " WHERE kept.id = ranked.id AND kept.position <> ranked.position"
    )
    op.drop_constraint(
        op.f("ck_saved_view_sources_or_query_given"), "saved_view", schema="app", type_="check"
    )
    op.create_check_constraint(
        op.f("ck_saved_view_sources_or_query"),
        "saved_view",
        "(sources IS NULL) <> (query IS NULL)",
        schema="app",
    )
