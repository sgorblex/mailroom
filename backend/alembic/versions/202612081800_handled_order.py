"""The user's ordered list of Handled marks (``user.handled_order``, null for the default), and
whether an account follows it (``account_handled.follows``), or will once its server is first
asked (``pending``, the star until then). Every account so far keeps the mark it
chose: no row is still the star of its own choosing, and the rows there are follow nothing, so no
rule set acts on other mail. A row may now be the star, for an account the list made the star.

Revision ID: 202612081800
Revises: 202612051500
Create Date: 2026-12-08 18:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612081800"
down_revision: str | Sequence[str] | None = "202612051500"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "user", sa.Column("handled_order", postgresql.ARRAY(sa.Text()), nullable=True), schema="app"
    )
    op.add_column(
        "account_handled",
        sa.Column("follows", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )
    op.add_column(
        "account_handled",
        sa.Column("pending", sa.Boolean(), server_default=sa.false(), nullable=False),
        schema="app",
    )


def downgrade() -> None:
    # The star a row holds is the star no row means.
    op.execute("DELETE FROM app.account_handled WHERE mark = 'star'")
    op.drop_column("account_handled", "pending", schema="app")
    op.drop_column("account_handled", "follows", schema="app")
    op.drop_column("user", "handled_order", schema="app")
