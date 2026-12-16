"""The order of the actions on selected messages becomes that of the quick actions, which the open
message's bar and a row's buttons follow too: the appearance's ``selection_actions`` is renamed
``quick_actions``. Snooze and Mute, which it lacked, come after the actions it names.

The downgrade renames it back without them.

Revision ID: 202612150900
Revises: 202612141100
Create Date: 2026-12-15 09:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612150900"
down_revision: str | Sequence[str] | None = "202612141100"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE app.user
        SET appearance = (appearance - 'selection_actions')
            || jsonb_build_object('quick_actions', appearance -> 'selection_actions')
        WHERE appearance ? 'selection_actions'
        """
    )


def downgrade() -> None:
    op.execute(
        """
        UPDATE app.user
        SET appearance = (appearance - 'quick_actions') || jsonb_build_object(
            'selection_actions',
            COALESCE(
                (
                    SELECT jsonb_agg(action ORDER BY at)
                    FROM jsonb_array_elements(appearance -> 'quick_actions')
                        WITH ORDINALITY AS each(action, at)
                    WHERE action #>> '{}' NOT IN ('snooze', 'mute')
                ),
                '[]'::jsonb
            )
        )
        WHERE appearance ? 'quick_actions'
        """
    )
