from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Identity, Index, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class IdentitySignature(Base):
    """One of the signatures of an identity of one of the user's accounts
    (``mailroom.mail.signatures``). The account lives in mailroom-core's schema ``core``, keyed by
    its id there."""

    __tablename__ = "identity_signature"
    __table_args__ = (
        Index(
            "ix_app_identity_signature_name",
            "user_id",
            "account_id",
            "address",
            text("lower(name)"),
            unique=True,
        ),
        Index(
            "ix_app_identity_signature_default",
            "user_id",
            "account_id",
            "address",
            unique=True,
            postgresql_where=text("is_default"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(BigInteger)
    address: Mapped[str] = mapped_column(Text)
    """The identity's address, lowercase."""
    name: Mapped[str] = mapped_column(Text)
    """What the user picks it by: no two of an identity's, whatever the case."""
    is_default: Mapped[bool]
    """Messages from the identity start with it; at most one of an identity's, perhaps none."""
    html: Mapped[str] = mapped_column(Text)
    """Sanitised as an outgoing message's HTML is, its images in it as ``data:`` URLs."""
    text: Mapped[str] = mapped_column(Text)
    """``html`` as a message's text part has it."""
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
