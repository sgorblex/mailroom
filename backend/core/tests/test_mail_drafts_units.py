"""What needs no server: reading APPEND's raw response, and refusing before anything is opened."""

from types import SimpleNamespace
from typing import TYPE_CHECKING, cast

import pytest

from mailroom_core.mail import (
    Mailbox,
    MailConnections,
    MailError,
    MessageInput,
    MessageRef,
    OutgoingAttachment,
    appended_uid,
    check_sendable,
    find_drafts,
    save_draft,
)
from mailroom_core.mail.compose import is_own_draft
from mailroom_core.mail.drafts import drafts_copy

if TYPE_CHECKING:
    from collections.abc import Callable

    from mailroom_core.config import AccountConfig


@pytest.mark.parametrize(
    ("response", "uid"),
    [
        (b"[APPENDUID 1730000000 5] Append completed (0.002 + 0.000 secs).", 5),
        (b"[appenduid 1730000000 4294967295] done", 4294967295),
        (b"Append completed.", None),
        (b"", None),
        (None, None),
        (b"[APPENDUID 1 5] another folder's UIDVALIDITY", None),
        (b"[APPENDUID 1730000000 0] no such UID", None),
        (b"[APPENDUID 1730000000 4294967296] past 32 bits", None),
        (b"[APPENDUID 1730000000 5:7] a set, as MULTIAPPEND has", None),
        (b"Saved [APPENDUID 1730000000 5] in the text, not a code", None),
    ],
)
def test_reads_the_uid_of_appenduid(response: bytes | None, uid: int | None) -> None:
    assert appended_uid(response, 1730000000) == uid


def nothing_opens() -> MailConnections:
    """Connections that fail the test on any use."""
    return cast("MailConnections", SimpleNamespace())


def input_message(**fields: object) -> MessageInput:
    return MessageInput(sender=Mailbox("me@example.org"), subject="s", text="t", **fields)  # type: ignore[arg-type]


def account(mode: str = "direct") -> AccountConfig:
    return cast("AccountConfig", SimpleNamespace(id=1, send_mode=mode))


def test_an_account_with_sending_off_is_refused() -> None:
    with pytest.raises(MailError) as raised:
        check_sendable(account("off"))
    assert raised.value.code == "send_disabled"
    check_sendable(account("drafts"))

    with pytest.raises(MailError) as raised:
        save_draft(nothing_opens(), account("off"), input_message(), cap=10, note=print)
    assert raised.value.code == "send_disabled"


@pytest.mark.parametrize(
    "compose_id", ["", "with space", 'quo"te', "a\r\nb", "<x@y>", "ü", "x" * 65]
)
def test_a_compose_id_goes_nowhere_near_a_search_or_a_header_unless_plain(compose_id: str) -> None:
    with pytest.raises(MailError, match="compose id"):
        find_drafts(nothing_opens(), 1, compose_id)
    with pytest.raises(MailError, match="compose id"):
        save_draft(
            nothing_opens(), account(), input_message(), cap=10, note=print, compose_id=compose_id
        )


def test_uploads_over_the_cap_are_refused_first() -> None:
    upload = OutgoingAttachment("a", "text/plain", b"x" * 11)
    with pytest.raises(MailError) as raised:
        save_draft(
            nothing_opens(), account(), input_message(attachments=(upload,)), cap=10, note=print
        )
    assert raised.value.code == "too_large"


def test_a_foreign_header_is_not_a_mark() -> None:
    assert not is_own_draft(b"X-Mailroom-Draft: maybe\r\n")
    assert is_own_draft(b"X-MAILROOM-DRAFT: 1\r\n")


class GmailClient:
    """A folder of a fake Gmail: FETCH X-GM-MSGID by UID, UID SEARCH X-GM-MSGID by id."""

    def __init__(self, ids: dict[int, int]) -> None:
        self.ids = ids

    def fetch(self, uids: list[int], items: list[str]) -> dict[int, dict[bytes, int]]:
        assert items == ["X-GM-MSGID"]
        return {uid: {b"X-GM-MSGID": self.ids[uid]} for uid in uids if uid in self.ids}

    def _raw_command_untagged(self, command: bytes, arguments: list[object]) -> list[bytes]:
        assert command == b"SEARCH"
        wanted = int(cast("bytes", arguments[-1]))
        return [b" ".join(str(uid).encode() for uid, id_ in self.ids.items() if id_ == wanted)]


def gmail_connections(folders: dict[str, dict[int, int]], *, gmail: bool = True) -> MailConnections:
    """An account whose Drafts is `[Gmail]/Drafts` and All Mail `[Gmail]/All Mail`, each folder's
    messages given as UID: Gmail id."""
    paths = {"drafts": "[Gmail]/Drafts", "all": "[Gmail]/All Mail"}

    def with_mailbox(_account: int, path: str, _read_only: bool, fn: Callable[[object], object]):
        client = GmailClient(folders.get(path, {}))
        return fn(
            SimpleNamespace(gmail=gmail, uid_validity=7, client=client, path=path, handled=None)
        )

    return cast(
        "MailConnections",
        SimpleNamespace(
            special_folder=lambda _account, role: SimpleNamespace(path=paths[role]),
            folders=lambda _account: [SimpleNamespace(role=r, path=p) for r, p in paths.items()],
            with_mailbox=with_mailbox,
        ),
    )


def test_a_gmail_draft_named_in_all_mail_is_found_in_drafts() -> None:
    connections = gmail_connections(
        {"[Gmail]/All Mail": {12: 99, 13: 98}, "[Gmail]/Drafts": {4: 99}}
    )
    found = drafts_copy(connections, MessageRef(1, "[Gmail]/All Mail", 7, 12))
    assert found == MessageRef(1, "[Gmail]/Drafts", 7, 4)


def test_a_draft_already_in_drafts_is_itself() -> None:
    ref = MessageRef(1, "[Gmail]/Drafts", 7, 4)
    assert drafts_copy(nothing_opens_but_drafts(), ref) is ref


def nothing_opens_but_drafts() -> MailConnections:
    return cast(
        "MailConnections",
        SimpleNamespace(
            special_folder=lambda _account, _role: SimpleNamespace(path="[Gmail]/Drafts")
        ),
    )


@pytest.mark.parametrize(
    ("ref", "gmail"),
    [
        (MessageRef(1, "[Gmail]/All Mail", 7, 13), True),  # in All Mail, not in Drafts
        (MessageRef(1, "[Gmail]/All Mail", 7, 12), False),  # no Gmail ids off Gmail
        (MessageRef(1, "INBOX", 7, 12), True),  # neither Drafts nor All Mail
    ],
)
def test_a_message_that_is_no_draft_is_refused(ref: MessageRef, gmail: bool) -> None:
    connections = gmail_connections(
        {"[Gmail]/All Mail": {12: 99, 13: 98}, "[Gmail]/Drafts": {4: 99}}, gmail=gmail
    )
    with pytest.raises(MailError) as raised:
        drafts_copy(connections, ref)
    assert raised.value.code == "invalid_argument"


def test_a_gone_all_mail_message_is_not_found() -> None:
    connections = gmail_connections({"[Gmail]/All Mail": {}})
    with pytest.raises(MailError) as raised:
        drafts_copy(connections, MessageRef(1, "[Gmail]/All Mail", 7, 12))
    assert raised.value.code == "not_found"
