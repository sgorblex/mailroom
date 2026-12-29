"""What the app's mail tests share: the TLS settings they trust the mail servers with (the app
under test's, and their own clients'), a wait for the sends they start, and a mailbox that shows
its drafts as Gmail does.

Against the dev mail backends, whose certificates the dev CA signs, the tests verify TLS as
production does: ``MAILROOM_MAIL_CA_FILE`` names that CA (mise sets it). Against throwaway servers
(``scripts/test-mail.sh``, CI's detached steps), whose certificates nothing signs, the variable is
empty and the tests trust the server as mailroom-core's own tests do. That ``mail_ssl_context``
verifies is tested on its own (``test_api_accounts.py``).
"""

from __future__ import annotations

import os
import time
import zlib
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from imapclient import IMAPClient

from mailroom.mail.connections import MAIL_CA_FILE_ENV, mail_ssl_context
from mailroom_core.mail import MailboxContext, MailConnections, MessageRef, format_ref
from mailroom_core.testing import create_folders, raw_client, unverified_context

if TYPE_CHECKING:
    import ssl

    import pytest

    from mailroom.mail.sends import SendRunner
    from mailroom_core.mail import Folder
    from mailroom_core.testing import ImapTestServer

ALL_MAIL = "All Mail"


def mail_servers_ssl_context() -> ssl.SSLContext:
    """``mail_ssl_context()`` when ``MAILROOM_MAIL_CA_FILE`` names a CA, otherwise one that
    trusts any certificate."""
    if os.environ.get(MAIL_CA_FILE_ENV, "").strip():
        return mail_ssl_context()
    return unverified_context()


def settle_sends(runner: SendRunner, timeout: float = 30) -> None:
    """Waits for the runner's sends, filing and draft removal included: a send still running
    after its test would record its outcome in the next test's transaction."""
    deadline = time.monotonic() + timeout
    while True:
        with runner.lock:
            if runner.held.total() == 0:
                return
        assert time.monotonic() < deadline, "a send is still running"
        time.sleep(0.02)


class GmailMailbox:
    """The Dovecot user ``login`` (account 1) as Gmail shows its drafts: every one is in All Mail
    too, the two copies under one Gmail id, here a checksum of the message."""

    def __init__(self, server: ImapTestServer, login: str, monkeypatch: pytest.MonkeyPatch) -> None:
        self.server, self.login = server, login
        create_folders(server, login, ALL_MAIL)
        fetch = IMAPClient.fetch
        folders = MailConnections.folders

        def gmail_ids(client: IMAPClient, uids: Any) -> dict[int, int]:
            found = fetch(client, uids, ["BODY.PEEK[]"])
            return {uid: zlib.crc32(data[b"BODY[]"]) for uid, data in found.items()}

        def fetch_with_ids(client: IMAPClient, uids: Any, items: Any, *rest: Any) -> Any:
            if items == ["X-GM-MSGID"]:
                return {u: {b"X-GM-MSGID": id_} for u, id_ in gmail_ids(client, uids).items()}
            return fetch(client, uids, items, *rest)

        def gmail_uid(context: MailboxContext, wanted: int) -> int | None:
            uids = context.client.search("ALL")
            ids = gmail_ids(context.client, uids) if uids else {}
            return next((uid for uid, id_ in ids.items() if id_ == wanted), None)

        def with_all_mail(connections: MailConnections, *args: Any, **kwargs: Any) -> list[Folder]:
            found = folders(connections, *args, **kwargs)
            return [replace(f, role="all") if f.path == ALL_MAIL else f for f in found]

        monkeypatch.setattr(MailConnections, "folders", with_all_mail)
        monkeypatch.setattr(
            MailboxContext, "gmail", property(lambda each: each.path in {"Drafts", ALL_MAIL})
        )
        monkeypatch.setattr(IMAPClient, "fetch", fetch_with_ids)
        monkeypatch.setattr("mailroom_core.mail.drafts.gmail_uid", gmail_uid)

    def listed(self) -> str:
        """The All Mail ref of the newest draft, as a list of Drafts names it on Gmail."""
        with raw_client(self.server, self.login) as raw:
            raw.select_folder("Drafts", readonly=True)
            raw.copy([max(raw.search("ALL"))], ALL_MAIL)
            validity = raw.select_folder(ALL_MAIL, readonly=True)[b"UIDVALIDITY"]
            return format_ref(MessageRef(1, ALL_MAIL, validity, max(raw.search("ALL"))))
