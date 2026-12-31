"""The user's saved texts (``docs/requirements/mail-client.md``, *Saved texts*): written in the web
client's rich editor, kept as sanitised HTML with their text, by name, and put in a message by the
composer. What they say is taken as it is: nothing in it stands for something else."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Final

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from mailroom.errors import Refusal
from mailroom.models import SavedText, User
from mailroom_core import mail as core
from mailroom_core import render

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

MAX_HTML: Final = 20_000
MAX_NAME: Final = 60
NAME_PATTERN: Final = r"^[^\x00-\x1f\x7f]*[^\s\x00-\x1f\x7f][^\x00-\x1f\x7f]*$"
"""No control character, and something that shows."""
MAX_SAVED_TEXTS: Final = 100
"""Of a user."""
_NAME_INDEX: Final = "uq_saved_text_user_id_name"


def saved_texts_of(db: Session, user_id: int) -> list[SavedText]:
    """The user's, by name."""
    query = select(SavedText).where(SavedText.user_id == user_id)
    return list(db.scalars(query.order_by(func.lower(SavedText.name), SavedText.id)))


def add(db: Session, user_id: int, *, name: str, html: str) -> SavedText:
    """A new one, refused as ``change`` refuses, and with ``too_many`` past ``MAX_SAVED_TEXTS``."""
    # One at a time: the count is of the others.
    db.execute(select(User.id).where(User.id == user_id).with_for_update())
    query = select(func.count()).select_from(SavedText).where(SavedText.user_id == user_id)
    if (db.scalar(query) or 0) >= MAX_SAVED_TEXTS:
        message = f"You have {MAX_SAVED_TEXTS} saved texts already: remove one first."
        raise Refusal("conflict", "too_many", message)
    row = SavedText(user_id=user_id)
    _write(row, name=name, html=html)
    db.add(row)
    _commit(db)
    _log("saved_text_added", user_id, row.id)
    return row


def change(db: Session, user_id: int, saved_text_id: int, *, name: str, html: str) -> SavedText:
    """Its name and HTML (sanitised) in place of those it had. ``saved_text_not_found`` for none
    of the user's, ``saved_text_name_taken`` for a name another of theirs has and
    ``saved_text_empty`` for one without text."""
    row = _owned(db, user_id, saved_text_id)
    _write(row, name=name, html=html)
    _commit(db)
    _log("saved_text_changed", user_id, saved_text_id)
    return row


def remove(db: Session, user_id: int, saved_text_id: int) -> None:
    db.delete(_owned(db, user_id, saved_text_id))
    db.commit()
    _log("saved_text_removed", user_id, saved_text_id)


def _owned(db: Session, user_id: int, saved_text_id: int) -> SavedText:
    row = db.scalar(
        select(SavedText).where(SavedText.id == saved_text_id, SavedText.user_id == user_id)
    )
    if row is None:
        raise Refusal("not_found", "saved_text_not_found", "No such saved text.", coded=True)
    return row


def _write(row: SavedText, *, name: str, html: str) -> None:
    cleaned = render.outgoing_html(html, data_images=False, signature_mark=False).html.strip()
    text = core.html_text(cleaned).strip()
    if not text:
        raise Refusal("invalid", "saved_text_empty", "The saved text has no text.")
    row.name, row.html, row.text = name.strip(), cleaned, text


def _commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        if _NAME_INDEX not in str(error.orig):
            raise
        message = "Another of your saved texts has that name."
        raise Refusal("conflict", "saved_text_name_taken", message) from None


def _log(event: str, user_id: int, saved_text_id: int) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, "saved_text_id": saved_text_id})
