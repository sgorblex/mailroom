from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, String, Text, false
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class AccountFilterSettings(Base):
    """Whether the worker runs a user's filters on one of their accounts. The account itself lives
    in mailroom-core's schema ``core``, keyed by its id there; no row means off."""

    __tablename__ = "account_filter_settings"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    run_filters: Mapped[bool] = mapped_column(Boolean, server_default=false())


class AccountHandled(Base):
    """What one of a user's accounts keeps the Handled mark as (``mailroom.accounts.handled``);
    no row means the star, of the user's own choosing."""

    __tablename__ = "account_handled"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    mark: Mapped[str] = mapped_column(Text)
    """``star``, ``keyword:<name>`` or ``label:<name>`` (``mailroom_core.mail.parse_handled``)."""
    follows: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """Whether ``mark`` is what the user's list gave it (``User.handled_order``), rather than the
    user's choice for this account."""
    pending: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """A new account following the list whose server was not asked yet: ``mark`` is the star
    until it is (``mailroom.filters.handled.settle_handled``)."""


class AccountSignInState(Base):
    """A sign-in through a mail provider under way (``mailroom.accounts.provider_sign_in``), from
    its start to the provider's callback, single use. Only the SHA-256 of ``state`` is kept."""

    __tablename__ = "account_sign_in_state"

    state_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(Text)
    code_verifier: Mapped[str] = mapped_column(Text)
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    """The account signing in again or switching to the provider; None for a new one."""
    draft: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    """A new account's fields as the form had them, but its login and servers."""
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
