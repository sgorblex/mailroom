"""The images of a new message written down to be fetched before it is opened
(``mailroom.mail.arrival_images``): the ``note_images`` job, on the user's connections from the
worker's pool."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final

from mailroom.accounts.store import AccountNotFound, load_accounts, user_store
from mailroom.mail import remote_senders
from mailroom.mail.arrival_images import MAX_IMAGES, mode_of, want
from mailroom.mail.connections import PasswordMissing, unusable
from mailroom.mail.image_proxy import fits_token
from mailroom_core import mail as core
from mailroom_core.mail import MailError, parse_ref

if TYPE_CHECKING:
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.worker.context import Mailboxes
    from mailroom_core.mail import MailConnections, MessageRef, MessageView


PASSING: Final = frozenset({"unreachable", "timeout", "busy", "server_error"})
"""The refusals of a mail server that may answer later."""


def note_images(
    sessions: sessionmaker[Session], mailboxes: Mailboxes, user_id: int, account_id: int, ref: str
) -> int | None:
    """Write down the remote images of the message ``ref`` as waiting to be fetched, the first
    ``MAX_IMAGES``, if they are the user's to have fetched on arrival; how many. None for a message
    no longer there (a filter moved it) or an account that cannot be read: its images then load
    when they are shown. None when its server may answer later (``PASSING``)."""
    with sessions() as db:
        mode = mode_of(db, user_id)
    if mode == "off":
        return 0
    store = user_store(mailboxes.engine, user_id)
    try:
        if unusable(store, mailboxes.subkey, account_id) is not None:
            return 0
        loaded = load_accounts(store)
        account = loaded.account(account_id)
        message = parse_ref(ref)
        with mailboxes.lease(user_id, loaded.revision) as connections:
            if mode == "trusted":
                view = core.read_message(connections, message, body_chars=1, account=account)
                with sessions() as db:
                    if not _trusted(db, user_id, view):
                        return 0
            urls = _image_urls(connections, message)
    except MailError as error:
        return None if error.code in PASSING else 0
    except AccountNotFound, PasswordMissing:
        return 0
    with sessions() as db:
        # Read again: switched off meanwhile, the copies are gone and none may come back.
        if mode_of(db, user_id, held=True) == "off":
            return 0
        want(db, user_id, urls, datetime.now(UTC))
        db.commit()
    return len(urls)


def _trusted(db: Session, user_id: int, view: MessageView) -> bool:
    """Whether the message shows its images without asking: DMARC passed for its one sender,
    whom the user remembered."""
    sender = remote_senders.verified_sender(view)
    return sender is not None and remote_senders.remembered(db, user_id, sender)


def _image_urls(connections: MailConnections, message: MessageRef) -> list[str]:
    """The image sources the HTML view would have the proxy answer, as it would name them."""
    urls: dict[str, None] = {}

    def noted(url: str) -> None:
        if fits_token(url) and len(urls) < MAX_IMAGES:
            urls[url] = None

    core.html_view(connections, message, remote=True, max_inline_bytes=0, remote_image=noted)
    return list(urls)
