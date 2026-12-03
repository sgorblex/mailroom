"""A rule set's trigger ``new_mail`` becomes ``automatic``: nothing else of it changes, and none
becomes enabled. Past runs keep the trigger they recorded, new ones record ``automatic``.

The downgrade gives both back ``new_mail``, the only trigger of that kind the version before knows.

Revision ID: 202611251400
Revises: 202611251000
Create Date: 2026-11-25 14:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202611251400"
down_revision: str | Sequence[str] | None = "202611251000"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    _drop_checks()
    op.execute("UPDATE app.rule_set SET trigger = 'automatic' WHERE trigger = 'new_mail'")
    _check("rule_set", "trigger IN ('automatic', 'scheduled', 'manual')")
    _check("filter_run", "trigger IN ('automatic', 'scheduled', 'manual', 'new_mail')")


def downgrade() -> None:
    _drop_checks()
    for table in ("rule_set", "filter_run"):
        op.execute(f"UPDATE app.{table} SET trigger = 'new_mail' WHERE trigger = 'automatic'")
        _check(table, "trigger IN ('new_mail', 'scheduled', 'manual')")


def _drop_checks() -> None:
    for table in ("rule_set", "filter_run"):
        op.drop_constraint(op.f(f"ck_{table}_trigger"), table, schema="app", type_="check")


def _check(table: str, condition: str) -> None:
    op.create_check_constraint(op.f(f"ck_{table}_trigger"), table, condition, schema="app")
