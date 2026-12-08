"""What each of a user's accounts keeps the Handled mark as (``app.account_handled``): the star
(no row), an IMAP keyword or a Gmail label, chosen for the account or the first of the user's list
(``app.user.handled_order``) its server can keep. mailroom-core's connections look it up as they
read, search and mark (``user_connections``); the mail index, when it answers in their place."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert

from mailroom.models import AccountHandled, User
from mailroom_core.mail import HANDLED_KEYWORD, HANDLED_LABEL, STAR, HandledMark, parse_handled

if TYPE_CHECKING:
    from sqlalchemy.engine import Connection
    from sqlalchemy.orm import Session


DEFAULT_ORDER: Final = (
    HandledMark("keyword", HANDLED_KEYWORD),
    HandledMark("label", HANDLED_LABEL),
    STAR,
)
"""The list of a user who never ordered one: a keyword where the server keeps them, else a label
on Gmail, else the star."""


def handled_order(db: Session | Connection, user_id: int) -> list[HandledMark]:
    """The user's list of Handled marks, one of each kind, in their order."""
    kept = db.scalar(select(User.handled_order).where(User.id == user_id))
    return list(DEFAULT_ORDER) if kept is None else [parse_handled(text) for text in kept]


def store_handled_order(db: Session, user_id: int, order: list[HandledMark]) -> None:
    """Keep ``order``; the default is no list. The caller commits."""
    kept = None if tuple(order) == DEFAULT_ORDER else [str(mark) for mark in order]
    db.execute(update(User).where(User.id == user_id).values(handled_order=kept))


def handled_follows(db: Session | Connection, user_id: int) -> set[int]:
    """The user's accounts whose mark is what their list gave it."""
    return set(
        db.scalars(
            select(AccountHandled.account_id).where(
                AccountHandled.user_id == user_id, AccountHandled.follows
            )
        )
    )


def handled_pending(db: Session | Connection, user_id: int) -> set[int]:
    """The user's new accounts following their list whose server was not asked yet."""
    return set(
        db.scalars(
            select(AccountHandled.account_id).where(
                AccountHandled.user_id == user_id, AccountHandled.pending
            )
        )
    )


def handled_marks(db: Session | Connection, user_id: int) -> dict[int, HandledMark]:
    """The mark of each of the user's accounts that has a row (any that keeps Handled as something
    but the star); the others keep the star."""
    rows = db.execute(
        select(AccountHandled.account_id, AccountHandled.mark).where(
            AccountHandled.user_id == user_id
        )
    )
    return {account_id: parse_handled(mark) for account_id, mark in rows}


def handled_mark(db: Session | Connection, user_id: int, account_id: int) -> HandledMark:
    """What the account keeps Handled as."""
    mark = db.scalar(
        select(AccountHandled.mark).where(
            AccountHandled.user_id == user_id, AccountHandled.account_id == account_id
        )
    )
    return STAR if mark is None else parse_handled(mark)


def handled_folder(
    db: Session | Connection, user_id: int, account_id: int, folder: str, delimiter: str | None
) -> str | None:
    """The label the account keeps Handled as, when ``folder`` is its folder or holds it."""
    mark = handled_mark(db, user_id, account_id)
    if mark.kind != "label":
        return None
    within = bool(delimiter) and mark.name.startswith(f"{folder}{delimiter}")
    return mark.name if within or mark.name == folder else None


def renamed_handled(
    db: Session | Connection,
    user_id: int,
    account_id: int,
    old: str,
    new: str,
    delimiter: str | None,
) -> HandledMark | None:
    """The account's mark once the folder ``old`` is ``new``; None when it is not a label there.
    ``MailError`` (``invalid_argument``) when Handled cannot be kept as a label so named."""
    label = handled_folder(db, user_id, account_id, old, delimiter)
    return None if label is None else parse_handled(f"label:{new}{label[len(old) :]}")


def store_handled_mark(
    db: Session,
    user_id: int,
    account_id: int,
    mark: HandledMark,
    *,
    follows: bool = False,
    pending: bool = False,
) -> None:
    """Keep ``mark`` for the account, the user's list's when ``follows``, until its server is
    asked when ``pending``; the star of the user's own choosing is no row. The caller commits."""
    if mark == STAR and not follows:
        db.execute(
            delete(AccountHandled).where(
                AccountHandled.user_id == user_id, AccountHandled.account_id == account_id
            )
        )
        return
    statement = insert(AccountHandled).values(
        user_id=user_id, account_id=account_id, mark=str(mark), follows=follows, pending=pending
    )
    db.execute(
        statement.on_conflict_do_update(
            index_elements=[AccountHandled.user_id, AccountHandled.account_id],
            set_={
                "mark": statement.excluded.mark,
                "follows": statement.excluded.follows,
                "pending": statement.excluded.pending,
            },
        )
    )
