"""Read receipts (``mail.receipts``): which messages may have one, and the one that is sent."""

from email import message_from_bytes, policy

import pytest

from mailroom_core.config import AccountConfig
from mailroom_core.mail import Addressed, Mailbox, ReceiptRequest, compose, read_receipt
from mailroom_core.mail.message_headers import MAX_BYTES, parse_headers
from mailroom_core.mail.receipts import (
    ReturnedReceipt,
    receipt_request,
    receipts_asked_of,
    returned_receipt,
)
from mailroom_core.mail.structure import analyse_structure

ACCOUNT = AccountConfig.model_validate(
    {
        "id": 1,
        "login": "me",
        "send_mode": "direct",
        "auth": {"type": "password"},
        "imap": {"host": "127.0.0.1", "port": 9, "tls": "implicit"},
        "smtp": {"host": "127.0.0.1", "port": 9, "tls": "implicit"},
        "identities": [
            {"address": "me@example.org", "default": True},
            {"address": "alias@example.org", "name": "Alias"},
        ],
    }
)
ASKED = b"Disposition-Notification-To: Ana <Ana@Example.org>\r\n"
TEXT = (b"TEXT", b"PLAIN", None, None, None, b"7BIT", 5, 1)
NOTIFICATION = (b"MESSAGE", b"DISPOSITION-NOTIFICATION", None, None, None, b"7BIT", 5)


def asked(
    headers: bytes = ASKED,
    *,
    structure: tuple[object, ...] = TEXT,
    sender: str = "ana@example.org",
    message_id: str | None = "<m1@example.org>",
    flags: tuple[str, ...] = ("\\Seen",),
) -> ReceiptRequest | None:
    return receipt_request(
        ACCOUNT,
        parse_headers(headers),
        analyse_structure(structure),
        Addressed(to=("alias@example.org",)),
        senders=[sender],
        message_id=message_id,
        flags=flags,
    )


def test_a_receipt_is_asked_at_the_senders_address_from_the_identity_reached() -> None:
    assert asked() == ReceiptRequest(
        to="ana@example.org",
        sender=Mailbox("alias@example.org", "Alias"),
        message_id="<m1@example.org>",
        answered=False,
    )
    answered = asked(flags=("$mdnsent",))
    assert answered is not None
    assert answered.answered


@pytest.mark.parametrize(
    "headers",
    [
        b"",
        b"Disposition-Notification-To: \r\n",
        b"Disposition-Notification-To: Ana\r\n",
        b"Disposition-Notification-To: a@example.org, b@example.org\r\n",
        ASKED + ASKED,
        ASKED + b"Disposition-Notification-Options: x=optional,1; y=Required,2\r\n",
        b"Disposition-Notification-To: " + b"(" * 2000 + b"a@example.org\r\n",
        ASKED + b"X-Original-To: " + b"a" * MAX_BYTES + b"\r\n",
        b"Return-Receipt-To: ana@example.org\r\n",
    ],
    ids=["none", "empty", "name", "several", "repeated", "required", "long", "cut", "other"],
)
def test_what_cannot_be_honoured_is_not_asked(headers: bytes) -> None:
    assert asked(headers) is None


def test_an_optional_option_does_not_stand_in_the_way() -> None:
    options = b"Disposition-Notification-Options: signed-receipt-protocol=optional,pkcs7\r\n"
    assert asked(ASKED + options) is not None


def test_receipts_drafts_own_mail_and_nameless_mail_ask_for_none() -> None:
    report = ([TEXT, NOTIFICATION], b"REPORT")
    assert asked(structure=report) is None
    assert asked(flags=("\\Draft",)) is None
    assert asked(sender="Me@example.org") is None
    assert asked(b"Disposition-Notification-To: me@example.org\r\n") is None
    assert asked(message_id=None) is None


def test_the_receipt_is_a_disposition_notification_from_the_identity() -> None:
    request = asked()
    assert request is not None
    composed = compose(read_receipt(request, "Contratto è\r\nBcc: x@example.org"))
    # Not the null path: a relay past the user's own server may refuse it, and nobody is told.
    assert composed.envelope.sender == "alias@example.org"
    assert composed.envelope.recipients == ("ana@example.org",)
    message = message_from_bytes(composed.wire, policy=policy.default)
    assert message["Bcc"] is None
    assert message["From"] == "Alias <alias@example.org>"
    assert message["In-Reply-To"] == "<m1@example.org>"
    assert message["Auto-Submitted"] == "auto-replied"
    assert message.get_content_type() == "multipart/report"
    assert message.get_param("report-type") == "disposition-notification"
    said, notification = message.iter_parts()
    assert "alias@example.org" in said.get_content()
    assert notification.get_content_type() == "message/disposition-notification"
    assert (
        b"Reporting-UA: Mailroom\r\n"
        b"Final-Recipient: rfc822;alias@example.org\r\n"
        b"Original-Message-ID: <m1@example.org>\r\n"
        b"Disposition: manual-action/MDN-sent-manually; displayed\r\n"
    ) in composed.wire


def test_a_message_id_that_is_none_is_left_out_of_the_notification() -> None:
    request = asked(message_id="<m 1> Disposition: x")
    assert request is not None
    assert b"Original-Message-ID" not in compose(read_receipt(request, "")).wire


def test_a_receipt_that_came_back_says_which_message_was_opened_or_deleted() -> None:
    request = asked()
    assert request is not None
    ours = compose(read_receipt(request, "")).wire
    notification = message_from_bytes(ours, policy=policy.default).get_payload(1).get_payload()
    text = notification if isinstance(notification, str) else str(notification[0])
    assert returned_receipt(text.encode()) == ReturnedReceipt("<m1@example.org>", opened=True)

    def said(
        disposition: str, original: str = "Original-Message-ID:\r\n <m1@example.org>"
    ) -> object:
        return returned_receipt(f"{original}\r\nDisposition: {disposition}\r\n".encode())

    assert said("automatic-action/MDN-sent-automatically; Deleted/error") == ReturnedReceipt(
        "<m1@example.org>", opened=False
    )
    assert said("automatic-action/MDN-sent-automatically; processed") is None
    assert said("displayed", original="X: y") is None
    assert returned_receipt(b"") is None


def test_only_the_accounts_own_message_asks_its_recipients() -> None:
    def of(
        headers: bytes = ASKED, sender: str = "Me@example.org", flags: tuple[str, ...] = ()
    ) -> tuple[str, ...] | None:
        return receipts_asked_of(
            ACCOUNT,
            parse_headers(headers),
            senders=[sender],
            recipients=["Ana@example.org", "bo@example.org", "ana@example.org"],
            flags=flags,
        )

    assert of() == ("ana@example.org", "bo@example.org")
    assert of(headers=b"") is None
    assert of(sender="ana@example.org") is None
    assert of(flags=("\\Seen", "\\Draft")) is None
