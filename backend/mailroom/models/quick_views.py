from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User
from mailroom.models.views import SavedView


class QuickView(Base):
    """A named way of looking at a list: what it keeps, in which order and what its rows show,
    switched to by its button above the list (``mailroom.mail.quick_views``). The built-in *All*
    is no row."""

    __tablename__ = "quick_view"
    __table_args__ = (UniqueConstraint("user_id", "name"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(Text)
    query: Mapped[str | None] = mapped_column(Text)
    """A line of the search syntax, criteria only (``filter_lines``); None to keep all."""
    oldest_first: Mapped[bool] = mapped_column(Boolean, server_default=false())
    hidden: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'"))
    """The parts of a row it leaves out (``quick_views.ROW_PARTS``)."""
    everywhere: Mapped[bool] = mapped_column(Boolean, server_default=true())
    """Offered above every list; else above its ``QuickViewPlace``s' only."""
    position: Mapped[int] = mapped_column(Integer)
    """0, 1, 2… among the user's quick views: their buttons' order."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class QuickViewPlace(Base):
    """A list a quick view is offered above, when it is not ``everywhere``, or is the default of
    (``is_default``: the list opens with it), or both: a folder of an account, a saved view or a
    built-in one. A folder's follows its folder renamed and goes with it deleted or with its
    account; a saved view's goes with the view."""

    __tablename__ = "quick_view_place"
    __table_args__ = (
        CheckConstraint(
            "(account_id IS NULL) = (folder IS NULL)"
            " AND num_nonnulls(folder, saved_view_id, built_in_view) = 1",
            name="one_place",
        ),
        UniqueConstraint(
            "quick_view_id", "account_id", "folder", name="uq_quick_view_place_folder"
        ),
        UniqueConstraint("quick_view_id", "saved_view_id", name="uq_quick_view_place_saved_view"),
        UniqueConstraint(
            "quick_view_id", "built_in_view", name="uq_quick_view_place_built_in_view"
        ),
        # One default a list.
        Index(
            "uq_quick_view_place_default_folder",
            "user_id",
            "account_id",
            "folder",
            unique=True,
            postgresql_where=text("is_default AND folder IS NOT NULL"),
        ),
        Index(
            "uq_quick_view_place_default_saved_view",
            "saved_view_id",
            unique=True,
            postgresql_where=text("is_default AND saved_view_id IS NOT NULL"),
        ),
        Index(
            "uq_quick_view_place_default_built_in_view",
            "user_id",
            "built_in_view",
            unique=True,
            postgresql_where=text("is_default AND built_in_view IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    quick_view_id: Mapped[int] = mapped_column(ForeignKey(QuickView.id, ondelete="CASCADE"))
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    """The account (mailroom-core's id) of ``folder``."""
    folder: Mapped[str | None] = mapped_column(Text)
    """As the server names it (``INBOX`` in capitals)."""
    saved_view_id: Mapped[int | None] = mapped_column(ForeignKey(SavedView.id, ondelete="CASCADE"))
    built_in_view: Mapped[str | None] = mapped_column(Text)
    """``all_inboxes`` or a view by role's key (``mailroom.auth.users.BUILT_IN_VIEWS``)."""
    is_default: Mapped[bool] = mapped_column(Boolean, server_default=false())
