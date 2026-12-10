"""An identity may have several signatures, each with a name, at most one the default. The one an
identity had becomes its default, named "Signature"; a downgrade keeps the default of each
identity, else its oldest.

Revision ID: 202612101000
Revises: 202612082020
Create Date: 2026-12-10 10:00:00

"""

from __future__ import annotations

from typing import TYPE_CHECKING

import sqlalchemy as sa
from alembic import op

if TYPE_CHECKING:
    from collections.abc import Sequence

revision: str = "202612101000"
down_revision: str | Sequence[str] | None = "202612082020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_IDENTITY = ["user_id", "account_id", "address"]


def upgrade() -> None:
    op.drop_constraint(
        op.f("pk_identity_signature"), "identity_signature", schema="app", type_="primary"
    )
    op.add_column(
        "identity_signature",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        schema="app",
    )
    op.create_primary_key(op.f("pk_identity_signature"), "identity_signature", ["id"], schema="app")
    op.add_column(
        "identity_signature",
        sa.Column("name", sa.Text(), server_default="Signature", nullable=False),
        schema="app",
    )
    op.add_column(
        "identity_signature",
        sa.Column("is_default", sa.Boolean(), server_default=sa.true(), nullable=False),
        schema="app",
    )
    # Only the rows already there take these.
    op.alter_column("identity_signature", "name", server_default=None, schema="app")
    op.alter_column("identity_signature", "is_default", server_default=None, schema="app")
    op.create_index(
        "ix_app_identity_signature_name",
        "identity_signature",
        [*_IDENTITY, sa.text("lower(name)")],
        unique=True,
        schema="app",
    )
    op.create_index(
        "ix_app_identity_signature_default",
        "identity_signature",
        _IDENTITY,
        unique=True,
        schema="app",
        postgresql_where=sa.text("is_default"),
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM app.identity_signature WHERE id NOT IN ("
        "SELECT DISTINCT ON (user_id, account_id, address) id FROM app.identity_signature "
        "ORDER BY user_id, account_id, address, is_default DESC, id)"
    )
    op.drop_index(
        "ix_app_identity_signature_default",
        table_name="identity_signature",
        schema="app",
        postgresql_where=sa.text("is_default"),
    )
    op.drop_index("ix_app_identity_signature_name", table_name="identity_signature", schema="app")
    op.drop_constraint(
        op.f("pk_identity_signature"), "identity_signature", schema="app", type_="primary"
    )
    op.drop_column("identity_signature", "is_default", schema="app")
    op.drop_column("identity_signature", "name", schema="app")
    op.drop_column("identity_signature", "id", schema="app")
    op.create_primary_key(
        op.f("pk_identity_signature"), "identity_signature", _IDENTITY, schema="app"
    )
