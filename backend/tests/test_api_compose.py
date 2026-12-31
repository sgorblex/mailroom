"""Drafts and sends over the REST routes (``docs/requirements/mail-client.md``, *Slice C*) against
real Dovecot and Mailpit (``IMAP_TEST_*``, ``SMTP_TEST_*``, ``MAILPIT_TEST_API``), or a scripted
SMTP stub where the server has to misbehave; skipped without them. Each test logs in as a fresh
mailbox user and sends to addresses nobody else uses, so the Mailpit counts are its own."""

from __future__ import annotations

import base64
import inspect
import json
import logging
import re
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from email import message_from_bytes, policy
from email.message import EmailMessage
from typing import TYPE_CHECKING, Any, cast
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, text
from starlette.datastructures import UploadFile
from starlette.testclient import TestClient

from mailroom.accounts.store import load_accounts, user_store
from mailroom.auth.api_tokens import create_token
from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.auth.users import create_user
from mailroom.context import app_context
from mailroom.mail import service
from mailroom.mail.pool import USER_UPLOADS
from mailroom.mail.sends import SendRunner
from mailroom.mcp.groups import GROUPS
from mailroom.models import ReceiptAnswered
from mailroom.reach import WHOLE, Reach
from mailroom_core import send as gate
from mailroom_core.mail import MAX_HTML_BYTES, MailError, MessageRef, format_ref
from mailroom_core.store import SEND_CEILING
from mailroom_core.testing import (
    HANG_UP,
    MimeAttachment,
    SmtpStub,
    SmtpTestServer,
    create_folders,
    folder_contents,
    mime,
    raw_client,
    seed,
)
from tests.conftest import PASSWORD
from tests.support.mail import GmailMailbox, mail_servers_ssl_context, settle_sends
from tests.test_api_accounts import new_account

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from fastapi import FastAPI
    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.models import AuditRecord, User
    from mailroom_core.testing import ImapTestServer, RawMessage

MAIL = "/api/v1/mail"
ME = "me@example.org"
ALIAS = "alias@example.org"
PDF = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
PNG = b"\x89PNG\r\n\x1a\nfake"

pytestmark = pytest.mark.integration

pytestmark = pytest.mark.usefixtures("numbered_accounts")


def address(address: str, name: str = "") -> dict[str, str]:
    return {"name": name, "address": address}


def stranger() -> str:
    return f"to-{uuid.uuid4().hex}@example.org"


def detail(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def parsed(raw: bytes) -> EmailMessage:
    return cast("EmailMessage", message_from_bytes(raw, policy=policy.default))


class Composer:
    """The signed-in user's account ``work``, on a fresh Dovecot user with Drafts, Sent and
    Trash."""

    def __init__(
        self, client: TestClient, server: ImapTestServer, login: str, application: FastAPI
    ) -> None:
        self.client = client
        self.server = server
        self.login = login
        self.application = application

    def seed(self, message: str, folder: str = "INBOX", flags: tuple[str, ...] = ()) -> str:
        """Seeds a message; its ref."""
        uid = seed(self.server, self.login, folder, message, flags)
        with raw_client(self.server, self.login) as raw:
            validity = raw.select_folder(folder, readonly=True)[b"UIDVALIDITY"]
        return format_ref(MessageRef(1, folder, validity, uid))

    def contents(self, folder: str) -> list[RawMessage]:
        return folder_contents(self.server, self.login, folder)

    def post_draft(self, *, files: tuple[tuple[str, bytes, str], ...] = (), **fields: Any) -> Any:
        html = fields.pop("html", None)
        draft = {"account": 1, "compose_id": str(uuid.uuid4()), **fields}
        parts: list[Any] = [("draft", (None, json.dumps(draft)))]
        if html is not None:
            parts.append(("html", (None, html.encode())))
        parts += [("files[]", file) for file in files]
        return self.client.post(f"{MAIL}/drafts", files=parts)

    def save(self, **fields: Any) -> Any:
        response = self.post_draft(**fields)
        assert response.status_code == 201, response.text
        assert response.headers["cache-control"] == "private, no-store"
        return response.json()

    def read(self, ref: str) -> Any:
        response = self.client.get(f"{MAIL}/drafts/{ref}")
        assert response.status_code == 200, response.text
        return response.json()

    def post_send(self, ref: str, **body: Any) -> Any:
        return self.client.post(f"{MAIL}/drafts/{ref}/send", json=body)

    def settled(self) -> None:
        """Waits for the runner's sends, filing and draft removal included."""
        settle_sends(self.application.state.send_runner)

    def sent(self, ref: str, **body: Any) -> Any:
        """Sends ``ref``, waits for all of it; the send's result."""
        response = self.post_send(ref, **body)
        assert response.status_code == 202, response.text
        self.settled()
        return self.follow(response.json()["send_id"])

    def follow(self, send_id: str) -> Any:
        response = self.client.get(f"{MAIL}/sends/{send_id}")
        assert response.status_code == 200, response.text
        return response.json()

    def set_limits(self, engine: Engine, user_id: int, **limits: Any) -> None:
        store = user_store(engine, user_id)
        current = load_accounts(store)
        store.save_settings({**current.doc, "limits": limits}, current.revision)


def foreign_draft(composer: Composer, to: str) -> str:
    """A draft another client wrote, so with no ``compose_id``: its ref."""
    return composer.seed(
        mime("Elsewhere", sender=f"Me <{ME}>", to=to, text="Hello"), "Drafts", ("\\Draft",)
    )


def smtp_endpoint(server: SmtpTestServer) -> dict[str, Any]:
    return {"host": server.host, "port": server.port, "tls": "implicit"}


def imap_endpoint(server: ImapTestServer) -> dict[str, Any]:
    return {"host": server.host, "port": server.port, "tls": "implicit"}


def add_account(composer: Composer, label: str = "work", **changes: Any) -> None:
    created = composer.client.post(
        "/api/v1/accounts", json=account_fields(composer, label) | changes
    )
    assert created.status_code == 201, created.text


def account_fields(composer: Composer, label: str = "work") -> dict[str, Any]:
    return new_account(
        label,
        login=composer.login,
        password=composer.server.password,
        send_mode="direct",
        imap=imap_endpoint(composer.server),
        identities=[
            {"address": ME, "name": "Me", "default": True},
            {"address": ALIAS, "name": "Alias"},
        ],
    )


@pytest.fixture
def composer(
    user_client: TestClient,
    imap_server: ImapTestServer,
    smtp_server: SmtpTestServer,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> Composer:
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    login = imap_server.unique_user("compose")
    create_folders(imap_server, login, "Drafts", "Sent", "Trash")
    mine = Composer(user_client, imap_server, login, application)
    add_account(mine, smtp=smtp_endpoint(smtp_server))
    return mine


@pytest.fixture
def stubbed(composer: Composer, application: FastAPI, monkeypatch: pytest.MonkeyPatch) -> Composer:
    """``composer`` with a TLS context that trusts the SMTP stub too; IMAP keeps working."""
    context = mail_servers_ssl_context()
    for certificate in SmtpStub.trusted_context().get_ca_certs(binary_form=True):
        context.load_verify_locations(cadata=certificate)
    monkeypatch.setattr(application.state, "mail_ssl_context", context)
    return composer


def point_at(composer: Composer, stub: SmtpStub) -> None:
    fields = account_fields(composer)
    fields.pop("password")
    changed = composer.client.put("/api/v1/accounts/1", json=fields | {"smtp": stub.smtp()})
    assert changed.status_code == 200, changed.text


def test_signed_out_browsers_are_refused_uncached(api_client: TestClient) -> None:
    refused = [
        api_client.post(f"{MAIL}/drafts/prefill", json={"ref": "x", "mode": "reply"}),
        api_client.post(f"{MAIL}/drafts?convert=text", files=[("html", (None, "<p>x</p>"))]),
        api_client.post(f"{MAIL}/drafts", files=[("draft", (None, "{}"))]),
        api_client.get(f"{MAIL}/drafts/x"),
        api_client.get(f"{MAIL}/drafts/find", params={"account": 1, "compose_id": "b"}),
        api_client.delete(f"{MAIL}/drafts/x"),
        api_client.post(f"{MAIL}/drafts/x/send", json={}),
        api_client.post(f"{MAIL}/messages/x/invite/answer", json={}),
        api_client.post(f"{MAIL}/messages/x/receipt"),
        api_client.post(f"{MAIL}/messages/x/receipt/decline"),
        api_client.get(f"{MAIL}/sends/1"),
    ]
    for response in refused:
        assert response.status_code == 401
        assert response.headers["cache-control"] == "private, no-store"


def test_cross_site_writes_are_refused(composer: Composer) -> None:
    ref = composer.save(subject="Mine")["ref"]
    cross_site = {"Sec-Fetch-Site": "cross-site"}
    refused = [
        composer.client.post(f"{MAIL}/drafts", files=[("draft", (None, "{}"))], headers=cross_site),
        composer.client.post(
            f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "reply"}, headers=cross_site
        ),
        composer.client.delete(f"{MAIL}/drafts/{ref}", headers=cross_site),
        composer.client.post(f"{MAIL}/drafts/{ref}/send", json={}, headers=cross_site),
        composer.client.post(f"{MAIL}/messages/{ref}/invite/answer", json={}, headers=cross_site),
        composer.client.post(f"{MAIL}/messages/{ref}/receipt", headers=cross_site),
        composer.client.post(f"{MAIL}/messages/{ref}/receipt/decline", headers=cross_site),
    ]
    for response in refused:
        assert response.status_code == 403
        assert response.headers["cache-control"] == "private, no-store"
    assert len(composer.contents("Drafts")) == 1


def test_a_reply_starts_from_its_original_and_writes_nothing(composer: Composer) -> None:
    ref = composer.seed(
        mime(
            "Notes",
            sender="Ada <ada@example.org>",
            to=f"Alias <{ALIAS}>, Bob <bob@example.org>",
            message_id="<one@example.org>",
            text="Hello\nthere",
        )
    )
    answer = composer.client.post(f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "reply"})
    assert answer.status_code == 200, answer.text
    started = answer.json()
    assert started["account"] == 1
    assert started["from"] == ALIAS
    assert started["to"] == [address("ada@example.org", "Ada")]
    assert started["cc"] == started["bcc"] == started["attachments"] == []
    assert started["subject"] == "Re: Notes"
    assert started["answers"] == ref
    assert started["text"].startswith("\n\nOn ")
    assert "> Hello\n> there" in started["text"]

    everyone = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "reply_all"}
    ).json()
    assert [mailbox["address"] for mailbox in everyone["to"]] == [
        "ada@example.org",
        "bob@example.org",
    ]
    assert composer.contents("Drafts") == []


def test_a_prefill_quotes_the_date_in_the_users_time_zone(
    composer: Composer, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(composer.application.state, "session_maker", sessions)
    ref = composer.seed(mime("Notes", date="Wed, 1 Oct 2026 12:00:00 +0000", text="Hello"))

    def started(mode: str) -> str:
        answer = composer.client.post(f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": mode})
        return answer.json()["text"]

    assert started("reply").startswith("\n\nOn 2026-10-01 12:00, ")
    zone = {"time_zone": "Asia/Tokyo"}
    assert composer.client.put("/api/v1/auth/me/time-zone", json=zone).status_code == 200
    assert started("reply").startswith("\n\nOn 2026-10-01 21:00, ")
    assert "Date: 2026-10-01 21:00" in started("forward")

    # The zone the browser says it is in comes before the home zone.
    device = {"time_zone": "America/New_York"}
    assert composer.client.put("/api/v1/auth/me/device-time-zone", json=device).status_code == 200
    assert started("reply").startswith("\n\nOn 2026-10-01 08:00, ")


def test_a_forward_offers_the_attachments(composer: Composer) -> None:
    ref = composer.seed(
        mime(
            "Notes",
            text="Hello",
            attachments=[MimeAttachment("notes.pdf", "application/pdf", PDF)],
        )
    )
    started = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "forward"}
    ).json()
    assert started["from"] == ME
    assert started["to"] == []
    assert started["answers"] is None
    assert started["subject"] == "Fwd: Notes"
    assert "---------- Forwarded message" in started["text"]
    [offered] = started["attachments"]
    assert offered["ref"] == ref
    assert offered["name"] == "notes.pdf"

    assert started["forwards"] == ref
    to = stranger()
    saved = composer.save(
        to=[address(to)], forwards=ref, keep=[{"ref": ref, "part": offered["part"]}]
    )
    assert [part["name"] for part in saved["parts"]] == ["notes.pdf"]
    assert composer.read(saved["ref"])["forwards"] == ref

    result = composer.sent(saved["ref"])
    assert (result["state"], result["note_codes"]) == ("sent", [])
    flags = composer.client.get(f"{MAIL}/messages/{ref}").json()["flags"]
    assert (flags["forwarded"], flags["answered"]) == (True, False)


def related(html: str) -> str:
    """An HTML message showing one inline image, ``cid:logo@x``."""
    return (
        f"From: Shop <shop@example.org>\r\nTo: {ME}\r\nSubject: News\r\n"
        "Date: Wed, 1 Oct 2026 12:00:00 +0000\r\nMIME-Version: 1.0\r\n"
        'Content-Type: multipart/related; boundary="rel1"\r\n\r\n'
        "--rel1\r\nContent-Type: text/html; charset=utf-8\r\n"
        f"Content-Transfer-Encoding: quoted-printable\r\n\r\n{html.replace('=', '=3D')}\r\n"
        "--rel1\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\n"
        f"Content-Transfer-Encoding: base64\r\n\r\n{base64.b64encode(PNG).decode()}\r\n"
        "--rel1--\r\n"
    )


def test_a_prefill_gives_the_quote_and_the_forward_in_html_too(composer: Composer) -> None:
    ref = composer.seed(
        related('<p>Sale <b>today</b><img src="cid:logo@x"><script>alert(1)</script></p>')
    )

    def started(mode: str) -> Any:
        return composer.client.post(
            f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": mode}
        ).json()

    reply = started("reply")
    assert reply["html"].startswith(
        '<p style="margin:0"><br></p><div data-mailroom-signature></div><div>On 2026-10-01 12:00, Shop'
    )
    assert '<blockquote type="cite"><p>Sale <b>today</b>' in reply["html"]
    assert "script" not in reply["html"]
    assert "cid:" not in reply["html"]
    assert reply["inline"] == []

    forward = started("forward")
    assert "---------- Forwarded message" in forward["html"]
    assert '<img src="cid:logo@x">' in forward["html"]
    [shown] = forward["inline"]
    assert (shown["ref"], shown["content_id"], shown["type"]) == (ref, "logo@x", "image/png")

    plain = composer.seed(mime("Notes", text="Hello <there>"))
    quoted = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": plain, "mode": "reply"}
    ).json()
    assert '<blockquote type="cite"><div>Hello &lt;there&gt;</div></blockquote>' in quoted["html"]

    # The forward keeps the original's image as an inline part of its own.
    to = stranger()
    saved = composer.save(
        to=[address(to)],
        forwards=ref,
        html=f"<p>Look</p>{forward['html']}",
        keep=[{"ref": ref, "part": shown["part"], "inline": True}],
    )
    assert saved["parts"] == []
    assert [part["content_id"] for part in saved["inline"]] == ["logo@x"]
    assert composer.sent(saved["ref"])["state"] == "sent"
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    [delivered] = smtp.delivered_to(to)
    wire = parsed(delivered.raw)
    assert wire.get_content_type() == "multipart/related"
    [image] = [part for part in wire.walk() if part["Content-ID"] == "<logo@x>"]
    assert image.get_content() == PNG


def test_a_reply_quotes_only_the_selected_text(composer: Composer) -> None:
    ref = composer.seed(related("<p>Sale <b>today</b> and <i>tomorrow</i></p>"))

    def started(mode: str, quote: str | None) -> Any:
        answer = composer.client.post(
            f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": mode, "quote": quote}
        )
        assert answer.status_code == 200, answer.text
        return answer.json()

    reply = started("reply_all", "Sale today\r\n<and>")
    assert reply["text"].startswith("\n\nOn 2026-10-01 12:00, Shop")
    assert reply["text"].endswith(" wrote:\n> Sale today\n> <and>")
    assert reply["html"].endswith(
        '<blockquote type="cite"><div>Sale today<br>&lt;and&gt;</div></blockquote>'
    )
    assert "tomorrow" not in reply["html"]
    assert "tomorrow" in started("reply", " \n")["html"]
    assert "tomorrow" in started("forward", "Sale")["html"]

    too_long = {"ref": ref, "mode": "reply", "quote": "x" * (service.MAX_QUOTE_CHARS + 1)}
    assert composer.client.post(f"{MAIL}/drafts/prefill", json=too_long).status_code == 422


def test_a_prefill_carries_the_default_signature_of_the_identity_it_goes_from(
    composer: Composer,
    application: FastAPI,
    sessions: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The prefill reads the signature in a session of its own: inside the test's transaction.
    monkeypatch.setattr(application.state, "session_maker", sessions)
    for name, html in (("Short", "<p>A.</p>"), ("Full", "<p>Ada <b>L</b></p>")):
        new = {"address": ALIAS, "name": name, "html": html, "default": name == "Full"}
        signed = composer.client.post("/api/v1/accounts/1/signatures", json=new)
        assert signed.status_code == 201, signed.text
    ref = composer.seed(mime("Plans", sender="Ana <ana@x.org>", to=ALIAS, text="Friday?"))

    def started(mode: str) -> Any:
        return composer.client.post(
            f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": mode}
        ).json()

    reply = started("reply")
    assert reply["from"] == ALIAS
    assert reply["text"].startswith("\n\n-- \nAda L\n\nOn ")
    assert reply["html"].startswith(
        '<p style="margin:0"><br></p><div data-mailroom-signature><p>Ada <b>L</b></p></div><div>On '
    )
    forward = started("forward")
    assert forward["text"].startswith("\n\n-- \nAda L\n\n---------- Forwarded message")
    assert forward["html"].startswith(
        '<p style="margin:0"><br></p><div data-mailroom-signature><p>Ada <b>L</b></p>'
    )

    unsigned = composer.seed(mime("Plans", sender="Ana <ana@x.org>", to=ME, text="Friday?"))
    other = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": unsigned, "mode": "reply"}
    ).json()
    assert other["text"].startswith("\n\nOn ")
    assert other["html"].startswith(
        '<p style="margin:0"><br></p><div data-mailroom-signature></div><div>On '
    )


def test_an_html_draft_keeps_its_html_and_its_inline_images(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    html = (
        '<p>Hi <b>there</b> <a href="javascript:alert(1)">x</a></p>'
        '<img src="cid:logo@x"><img src="https://tracker.example/p.gif">'
        "<script>alert(1)</script>"
    )
    first = composer.save(
        compose_id=compose_id,
        to=[address("ada@example.org")],
        subject="Rich",
        text="ignored",
        html=html,
        content_ids=["logo@x", None],
        files=(("logo.png", PNG, "image/png"), ("notes.pdf", PDF, "application/pdf")),
    )
    assert [part["name"] for part in first["parts"]] == ["notes.pdf"]
    [inline] = first["inline"]
    assert inline["content_id"] == "logo@x"

    draft = composer.read(first["ref"])
    assert draft["lossy"] is False
    assert "Hi there" in draft["text"]
    assert "ignored" not in draft["text"]
    assert "<b>there</b>" in draft["html"]
    assert '<img src="cid:logo@x">' in draft["html"]
    for gone in ("script", "javascript", "tracker.example"):
        assert gone not in draft["html"]
    assert draft["inline"] == first["inline"]

    found = composer.client.get(
        f"{MAIL}/drafts/find", params={"account": 1, "compose_id": compose_id}
    ).json()
    assert found["inline"] == first["inline"]

    second = composer.save(
        compose_id=compose_id,
        ref=first["ref"],
        to=[address("ada@example.org")],
        subject="Rich",
        html=draft["html"].replace("Hi", "Hello"),
        keep=[
            {"ref": first["ref"], "part": inline["part"], "inline": True},
            {"ref": first["ref"], "part": first["parts"][0]["part"]},
        ],
    )
    again = composer.read(second["ref"])
    assert "Hello <b>there</b>" in again["html"]
    assert [part["content_id"] for part in again["inline"]] == ["logo@x"]
    assert [part["name"] for part in again["parts"]] == ["notes.pdf"]

    # Text alone makes it a plain-text draft again.
    plain = composer.save(compose_id=compose_id, ref=second["ref"], text="Plain now")
    assert (composer.read(plain["ref"])["html"], plain["inline"]) == (None, [])


def test_an_html_draft_past_the_text_read_cap_reads_back_whole_and_sends(
    composer: Composer,
) -> None:
    wide = '"é' * 1_000_000  # 3 MB of UTF-8, which JSON would have grown to 4 MB
    ref = composer.save(to=[address("ada@example.org")], subject="Wide", html=f"<p>{wide}</p>")[
        "ref"
    ]
    read = composer.read(ref)
    assert read["lossy"] is False
    assert read["html"] == f"<p>{wide}</p>\n"
    assert composer.sent(ref)["state"] == "sent"


def test_an_html_body_converts_to_the_text_it_is_sent_with(composer: Composer) -> None:
    def convert(html: str | bytes, name: str | None = None) -> Any:
        return composer.client.post(
            f"{MAIL}/drafts", params={"convert": "text"}, files=[("html", (name, html))]
        )

    converted = convert("<p>Hi <b>there</b></p><ul><li>one</li></ul><script>alert(1)</script>")
    assert converted.status_code == 200, converted.text
    text = converted.json()["text"]
    assert "Hi there" in text
    assert "one" in text
    assert "alert" not in text
    # 3 MiB of UTF-8 whose text stays within the plain-text cap: no other limit comes first.
    padded = "<p>Hi</p>" + "<!-- é -->" * ((MAX_HTML_BYTES - 9) // 11)
    assert convert(padded.encode()).json() == {"text": "Hi"}
    assert composer.contents("Drafts") == []

    assert detail(convert("x" * (MAX_HTML_BYTES + 1))) == (400, "invalid_argument")
    assert detail(convert("x" * 100_001)) == (400, "invalid_argument")
    assert detail(convert("<p>x</p>", "body.html")) == (400, "invalid_argument")
    other = composer.client.post(
        f"{MAIL}/drafts", params={"convert": "pdf"}, files=[("html", (None, "x"))]
    )
    assert other.status_code == 422


def test_a_kept_attachment_takes_a_new_name(composer: Composer) -> None:
    ref = composer.seed(
        mime("files", attachments=[MimeAttachment("a.pdf", "application/pdf", b"%PDF-1.4 x")])
    )
    keep = {"ref": ref, "part": "2"}
    saved = composer.save(text="x", keep=[keep | {"name": "Invoice\r\nX: 1.pdf"}])
    [part] = saved["parts"]
    assert (part["name"], part["type"]) == ("Invoice X: 1.pdf", "application/pdf")
    assert b"\r\nX: 1" not in composer.contents("Drafts")[0].source
    assert composer.post_draft(text="x", keep=[keep | {"name": ""}]).status_code == 422


def test_more_content_ids_than_files_are_refused(composer: Composer) -> None:
    refused = composer.post_draft(
        html="<p>x</p>", content_ids=["a@x", "b@x"], files=(("a.png", PNG, "image/png"),)
    )
    assert detail(refused) == (400, "invalid_argument")
    assert composer.post_draft(content_ids=["x" * 251]).status_code == 422
    assert detail(composer.post_draft(html="x" * (MAX_HTML_BYTES + 1))) == (400, "invalid_argument")
    as_file = composer.client.post(
        f"{MAIL}/drafts",
        files=[
            ("draft", (None, json.dumps({"account": 1, "compose_id": "c"}))),
            ("html", ("body.html", b"<p>x</p>", "text/html")),
        ],
    )
    assert detail(as_file) == (400, "invalid_argument")
    assert composer.contents("Drafts") == []


def test_a_forward_starts_from_the_identity_the_message_arrived_at(composer: Composer) -> None:
    ref = composer.seed(mime("Notes", to=f"Alias <{ALIAS}>", text="Hello"))
    started = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "forward"}
    ).json()
    assert started["from"] == ALIAS


def test_a_draft_cannot_both_answer_and_forward(composer: Composer) -> None:
    ref = composer.seed(mime("Notes", text="Hello"))
    response = composer.post_draft(answers=ref, forwards=ref, to=[address(stranger())])
    assert response.status_code == 400, response.text
    assert composer.contents("Drafts") == []


def test_an_unsubscribe_by_mail_starts_a_draft_to_the_lists_one_address(
    composer: Composer,
) -> None:
    ref = composer.seed(
        "From: News <news@lists.example>\r\n"
        f"To: {ALIAS}\r\nSubject: Weekly\r\n"
        "List-Unsubscribe: <https://lists.example/u>,\r\n"
        " <mailto:leave@lists.example,spy@evil.example?subject=Leave%20weekly"
        "&cc=spy@evil.example&bcc=spy@evil.example&body=id%3D42&In-Reply-To=x>\r\n"
        "\r\nhello\r\n"
    )
    answer = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "unsubscribe"}
    )
    assert answer.status_code == 200, answer.text
    started = answer.json()
    assert started["from"] == ALIAS
    assert started["to"] == [address("leave@lists.example")]
    assert started["cc"] == started["bcc"] == started["attachments"] == []
    assert (started["subject"], started["text"], started["answers"]) == (
        "Leave weekly",
        "id=42",
        None,
    )
    assert (started["html"], started["inline"]) == (None, [])
    assert composer.contents("Drafts") == []

    plain = composer.seed(mime("No list", text="Hello"))
    refused = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": plain, "mode": "unsubscribe"}
    )
    assert (refused.status_code, refused.json()["detail"]["code"]) == (
        400,
        "no_unsubscribe_address",
    )


def test_a_recipient_no_send_could_reach_is_left_out_of_a_prefill(composer: Composer) -> None:
    ref = composer.seed(mime("Notes", sender="root@localhost", to=f"Me <{ME}>", text="Hello"))
    started = composer.client.post(
        f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "reply"}
    ).json()
    assert started["to"] == []


def test_saving_replaces_the_previous_version(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    bcc = address(stranger(), "Hidden")
    first = composer.save(
        compose_id=compose_id,
        to=[address("ada@example.org", "Ada")],
        bcc=[bcc],
        subject="First",
        text="One",
        files=(("notes.pdf", PDF, "application/pdf"),),
    )
    assert first["replaced"] is False
    assert first["autosave"] is True
    [part] = first["parts"]
    assert part["name"] == "notes.pdf"

    second = composer.save(
        compose_id=compose_id,
        ref=first["ref"],
        **{"from": ALIAS},
        to=[address("ada@example.org", "Ada")],
        bcc=[bcc],
        subject="Second",
        text="Two",
        keep=[{"ref": first["ref"], "part": part["part"]}],
    )
    assert second["replaced"] is True
    assert second["ref"] != first["ref"]
    assert [p["name"] for p in second["parts"]] == ["notes.pdf"]
    [stored] = composer.contents("Drafts")
    assert stored.subject == "Second"
    assert set(stored.flags) >= {"\\Draft", "\\Seen"}
    assert not composer.contents("Trash")

    draft = composer.read(second["ref"])
    assert draft["compose_id"] == compose_id
    assert draft["from"] == ALIAS
    assert draft["to"] == [address("ada@example.org", "Ada")]
    assert draft["bcc"] == [bcc]
    assert draft["subject"] == "Second"
    assert draft["text"].strip() == "Two"
    assert draft["lossy"] is False
    assert draft["send"] is None
    assert draft["answers"] is None

    found = composer.client.get(
        f"{MAIL}/drafts/find", params={"account": 1, "compose_id": compose_id}
    )
    assert found.status_code == 200
    assert found.json() == {"ref": second["ref"], "parts": second["parts"], "inline": []}
    assert detail(
        composer.client.get(
            f"{MAIL}/drafts/find", params={"account": 1, "compose_id": str(uuid.uuid4())}
        )
    ) == (404, "not_found")


def test_a_draft_is_valid_without_recipients_but_a_send_is_not(composer: Composer) -> None:
    ref = composer.save(subject="To whom?", text="Later")["ref"]
    assert detail(composer.post_send(ref)) == (400, "invalid_argument")
    assert composer.client.get(f"{MAIL}/sends/1").status_code == 404


def test_saved_headers_stay_one_line(composer: Composer) -> None:
    ref = composer.save(
        to=[address(stranger(), "Name\r\nBcc: evil@example.org")],
        subject="Hello\r\nBcc: evil@example.org",
    )["ref"]
    [stored] = composer.contents("Drafts")
    headers = parsed(stored.source)
    assert headers.get_all("Bcc") is None
    assert "\n" not in str(headers["Subject"])
    assert composer.read(ref)["bcc"] == []


def test_a_draft_written_elsewhere_keeps_its_thread_and_goes_to_trash(composer: Composer) -> None:
    ref = composer.seed(
        mime(
            "Mine",
            sender=f"Me <{ME}>",
            to="ada@example.org",
            message_id="<elsewhere@example.org>",
            references="<thread@example.org>",
            in_reply_to="<thread@example.org>",
            text="Hello",
        ),
        "Drafts",
        ("\\Draft",),
    )
    draft = composer.read(ref)
    assert draft["compose_id"] is None

    # Saving replaces it: the old version is not ours to expunge.
    saved = composer.save(ref=ref, to=draft["to"], subject="Mine", text="Better")
    assert saved["replaced"] is True
    assert [message.subject for message in composer.contents("Trash")] == ["Mine"]
    [stored] = composer.contents("Drafts")
    assert parsed(stored.source)["In-Reply-To"] == "<thread@example.org>"

    other = composer.seed(mime("Other", text="x"), "Drafts", ("\\Draft",))
    assert composer.client.delete(f"{MAIL}/drafts/{other}").json() == {"removed": "trashed"}
    assert composer.client.delete(f"{MAIL}/drafts/{saved['ref']}").json() == {"removed": "expunged"}
    assert composer.contents("Drafts") == []


def test_a_version_keeps_the_compose_id_of_the_one_it_replaces(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    ref = composer.save(compose_id=compose_id, subject="One", text="Hello")["ref"]

    refused = composer.post_draft(ref=ref, subject="Two", text="Hello")

    assert detail(refused) == (400, "invalid_argument")
    assert "compose_id" in refused.json()["detail"]["message"]
    assert [message.subject for message in composer.contents("Drafts")] == ["One"]
    assert composer.read(ref)["compose_id"] == compose_id


def test_a_new_compose_id_cannot_get_round_an_unknown_delivery(stubbed: Composer) -> None:
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        ref = stubbed.save(to=[address(stranger())], subject="Maybe", text="Hello")["ref"]
        assert stubbed.sent(ref)["state"] == "unknown"

        assert detail(stubbed.post_draft(ref=ref, text="Again")) == (400, "invalid_argument")

        assert detail(stubbed.post_send(ref)) == (409, "delivery_unknown")
        assert len(stub.messages) == 1


def test_a_draft_written_elsewhere_cannot_be_saved_past_its_unknown_send(
    stubbed: Composer,
) -> None:
    """Its key is its ref, so a new version would be free to go out again, with nobody asked."""
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        ref = foreign_draft(stubbed, stranger())
        assert stubbed.sent(ref)["state"] == "unknown"

        refused = stubbed.post_draft(ref=ref, to=[address(stranger())], text="Better")

        assert detail(refused) == (409, "draft_not_editable")
        assert [message.subject for message in stubbed.contents("Drafts")] == ["Elsewhere"]
        assert detail(stubbed.post_send(ref)) == (409, "delivery_unknown")
        assert len(stub.messages) == 1


def test_a_draft_written_elsewhere_cannot_be_saved_after_it_was_sent(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    ref = foreign_draft(composer, to)
    monkeypatch.setattr(gate, "file_sent", lambda *_args: False)
    assert composer.sent(ref)["state"] == "sent"

    refused = composer.post_draft(ref=ref, to=[address(to)], text="Better")

    assert detail(refused) == (409, "draft_not_editable")
    assert composer.post_send(ref).status_code == 200
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_draft_written_elsewhere_cannot_be_saved_while_it_goes(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    ref = foreign_draft(composer, to)
    real = gate.deliver
    entered = threading.Event()
    release = threading.Event()

    def held_back(*args: Any) -> Any:
        entered.set()
        assert release.wait(30)
        return real(*args)

    monkeypatch.setattr(gate, "deliver", held_back)
    assert composer.post_send(ref).status_code == 202
    assert entered.wait(10)

    assert detail(composer.post_draft(ref=ref, to=[address(to)], text="Better")) == (
        409,
        "draft_not_editable",
    )
    release.set()
    composer.settled()
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_draft_written_elsewhere_can_be_saved_after_a_failed_send(stubbed: Composer) -> None:
    """Nothing left, so no send holds it, and its next version is an own draft."""
    with SmtpStub(end_reply=b"554 no\r\n") as stub:
        point_at(stubbed, stub)
        ref = foreign_draft(stubbed, stranger())
        assert stubbed.sent(ref)["state"] == "failed"

        saved = stubbed.save(ref=ref, to=[address(stranger())], text="Better")

        assert saved["replaced"] is True
        assert stubbed.read(saved["ref"])["send"] is None


def test_a_delivered_draft_written_elsewhere_stays_held_once_it_is_gone(stubbed: Composer) -> None:
    """Delivery moved it to Trash, so its ref reads as nothing, and only the send under that ref
    can stop a second delivery: a save or a retry from a client that held the ref."""
    with SmtpStub() as stub:
        point_at(stubbed, stub)
        ref = foreign_draft(stubbed, stranger())
        sent = stubbed.sent(ref)
        assert sent["state"] == "sent"
        assert stubbed.contents("Drafts") == []
        assert [message.subject for message in stubbed.contents("Trash")] == ["Elsewhere"]

        refused = stubbed.post_draft(ref=ref, to=[address(stranger())], text="Better")

        assert detail(refused) == (409, "draft_not_editable")
        held = {"send_id": sent["send_id"], "state": "sent", "code": None}
        assert refused.json()["detail"]["send"] == held
        assert stubbed.contents("Drafts") == []

        replay = stubbed.post_send(ref)

        assert replay.status_code == 200
        assert replay.json()["send_id"] == sent["send_id"]
        assert replay.json()["state"] == "sent"
        stubbed.settled()
        assert len(stub.messages) == 1


def test_a_gone_draft_written_elsewhere_with_an_unknown_send_goes_no_further(
    stubbed: Composer,
) -> None:
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        ref = foreign_draft(stubbed, stranger())
        send = stubbed.sent(ref)
        assert send["state"] == "unknown"
        assert stubbed.client.delete(f"{MAIL}/drafts/{ref}").status_code == 200

        refused = stubbed.post_draft(ref=ref, to=[address(stranger())], text="Better")
        assert detail(refused) == (409, "draft_not_editable")
        assert refused.json()["detail"]["send"]["state"] == "unknown"
        assert detail(stubbed.post_send(ref)) == (409, "delivery_unknown")
        assert detail(stubbed.post_send(ref, confirm_resend=True)) == (404, "not_found")

        assert stubbed.follow(send["send_id"])["state"] == "unknown"
        assert stubbed.contents("Drafts") == []
        assert len(stub.messages) == 1


def test_a_gone_draft_written_elsewhere_still_going_answers_the_same_send(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    ref = foreign_draft(composer, to)
    real = gate.deliver
    entered = threading.Event()
    release = threading.Event()

    def held_back(*args: Any) -> Any:
        entered.set()
        assert release.wait(30)
        return real(*args)

    monkeypatch.setattr(gate, "deliver", held_back)
    started = composer.post_send(ref)
    assert started.status_code == 202
    assert entered.wait(10)
    assert composer.client.delete(f"{MAIL}/drafts/{ref}").status_code == 200

    retried = composer.post_send(ref)

    assert retried.status_code == 202
    assert retried.json() == started.json()
    release.set()
    composer.settled()
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_gone_draft_written_elsewhere_after_a_failed_send_is_just_gone(
    stubbed: Composer,
) -> None:
    with SmtpStub(end_reply=b"554 no\r\n") as stub:
        point_at(stubbed, stub)
        ref = foreign_draft(stubbed, stranger())
        assert stubbed.sent(ref)["state"] == "failed"
        assert stubbed.client.delete(f"{MAIL}/drafts/{ref}").status_code == 200

        saved = stubbed.post_draft(ref=ref, to=[address(stranger())], text="Better")

        assert detail(saved) == (404, "not_found")
        assert detail(stubbed.post_send(ref)) == (404, "not_found")


def test_a_gone_own_draft_is_just_gone(composer: Composer) -> None:
    """Its key survives in its ``compose_id``, which a new version carries, so no send holds it."""
    to = stranger()
    compose_id = str(uuid.uuid4())
    ref = composer.save(compose_id=compose_id, to=[address(to)], subject="Mine")["ref"]
    assert composer.sent(ref)["state"] == "sent"

    refused = composer.post_draft(ref=ref, compose_id=compose_id, to=[address(to)], text="Better")

    assert detail(refused) == (404, "not_found")
    assert detail(composer.post_send(ref)) == (404, "not_found")


def test_another_users_send_holds_nothing_under_the_same_ref(
    composer: Composer,
    smtp_server: SmtpTestServer,
    db_session: Session,
    imap_server: ImapTestServer,
) -> None:
    """A ref is no secret and account ids repeat between users, so the same text can name a
    draft of theirs: the key is claimed per user, and another's send must not answer for it."""
    to = stranger()
    ref = foreign_draft(composer, to)
    assert composer.sent(ref)["state"] == "sent"

    bob = create_user(db_session, "bob", PASSWORD)
    composer.client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, bob))
    login = imap_server.unique_user("bob")
    create_folders(imap_server, login, "Drafts", "Sent", "Trash")
    theirs = Composer(composer.client, imap_server, login, composer.application)
    add_account(theirs, smtp=smtp_endpoint(smtp_server))

    saved = theirs.post_draft(ref=ref, to=[address(to)], text="Mine")
    sent = theirs.post_send(ref)

    assert detail(saved) in ((404, "not_found"), (409, "stale_reference"))
    assert detail(sent) == detail(saved)
    assert theirs.contents("Drafts") == []
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_stored_bare_cr_refuses_the_send_and_says_saving_fixes_it(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dovecot turns one into a line break on APPEND, and other servers need not, hence the
    source stood in for it."""
    to = stranger()
    ref = foreign_draft(composer, to)
    source = f"From: {ME}\r\nTo: {to}\rFrom: boss@example.org\r\n\r\nHello\r\n".encode()
    monkeypatch.setattr("mailroom_core.send.gate.draft_source", lambda *_args: source)

    refused = composer.post_send(ref)

    assert detail(refused) == (400, "invalid_argument")
    assert "saving it again" in refused.json()["detail"]["message"]
    assert smtp_server.delivered_to(to) == []


def test_only_drafts_are_read_sent_or_deleted_here(composer: Composer) -> None:
    ref = composer.seed(mime("Inbox", text="Keep me"))
    assert detail(composer.client.get(f"{MAIL}/drafts/{ref}")) == (400, "invalid_argument")
    assert detail(composer.client.delete(f"{MAIL}/drafts/{ref}")) == (400, "invalid_argument")
    assert detail(composer.post_send(ref)) == (400, "invalid_argument")
    assert [message.subject for message in composer.contents("INBOX")] == ["Inbox"]


def test_caps_are_refused_by_code(composer: Composer) -> None:
    many = [address(f"a{i}@example.org") for i in range(51)]
    cases: list[tuple[dict[str, Any], tuple[int, str]]] = [
        ({"to": many}, (400, "invalid_argument")),
        ({"subject": "x" * 999}, (400, "invalid_argument")),
        ({"text": "x" * 100_001}, (400, "invalid_argument")),
        ({"to": [address(f"a{i}@example.org") for i in range(11)]}, (400, "invalid_argument")),
        ({"to": [address("not an address")]}, (422, "recipient_refused")),
        ({"bcc": [address("two@example.org,three@example.org")]}, (422, "recipient_refused")),
        ({"from": "someone@example.org"}, (400, "invalid_argument")),
        ({"account": 99}, (404, "not_found")),
    ]
    for fields, refusal in cases:
        assert detail(composer.post_draft(**fields)) == refusal, fields
    assert composer.contents("Drafts") == []
    undeliverable = composer.post_draft(to=[address("not an address")])
    assert undeliverable.json()["detail"]["message"] == (
        "A recipient is not a deliverable address, or the mail server refused the message; "
        "nothing was sent."
    )


def test_uploads_go_under_the_type_their_bytes_show(composer: Composer) -> None:
    composer.save(
        files=(
            ("a.txt", PDF, "text/plain"),
            ("fake.png", b"no image", "image/png"),
            ("b.csv", b"a,b", "text/csv; charset=utf-8"),
        )
    )
    parts = parsed(composer.contents("Drafts")[0].source).walk()
    attached = [p.get_content_type() for p in parts if p.get_content_disposition() == "attachment"]
    assert attached == ["application/pdf", "application/octet-stream", "text/csv"]


def test_malformed_saves_are_refused(composer: Composer) -> None:
    unknown = composer.post_draft(extra=1)
    assert unknown.status_code == 422
    assert isinstance(unknown.json()["detail"], list)
    assert composer.post_draft(compose_id="not one!").status_code == 422
    assert composer.post_draft(keep=[{"ref": "x", "part": "2a"}]).status_code == 422
    assert composer.client.post(f"{MAIL}/drafts", json={}).status_code == 422
    assert (
        composer.client.post(f"{MAIL}/drafts", files=[("draft", (None, "nope"))]).status_code == 422
    )
    assert composer.client.get(f"{MAIL}/drafts/find", params={"account": 1}).status_code == 422
    assert composer.client.post(f"{MAIL}/drafts/x/send", json={"x": 1}).status_code == 422
    assert detail(composer.post_draft(ref="garbage")) == (400, "invalid_argument")


def test_upload_caps(composer: Composer, migrated_engine: Engine, user: User) -> None:
    eleven = tuple((f"f{i}.txt", b"x", "text/plain") for i in range(11))
    assert detail(composer.post_draft(files=eleven)) == (400, "invalid_argument")

    composer.set_limits(migrated_engine, user.id, attachment_max_mb=0.001)
    too_big = (("big.bin", b"x" * 2000, "application/octet-stream"),)
    refused = composer.post_draft(files=too_big)
    assert detail(refused) == (413, "too_large")
    assert refused.json()["detail"]["message"].startswith(
        "Too large: the message, attachment or upload is over its limit. Attachments may total"
    )
    assert composer.contents("Drafts") == []


def test_a_save_past_the_users_few_is_busy_before_its_body_is_read(
    composer: Composer, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    pool = composer.application.state.mail_pool

    def unread(*_args: Any, **_kwargs: Any) -> None:
        pytest.fail("the body was read")

    places = [pool.upload(user.id) for _ in range(USER_UPLOADS)]
    for place in places:
        place.__enter__()
    try:
        with monkeypatch.context() as held:
            held.setattr("starlette.requests.Request.form", unread)
            refused = composer.post_draft(subject="One too many")
        assert detail(refused) == (429, "busy")
    finally:
        for place in places:
            place.__exit__(None, None, None)
    assert composer.contents("Drafts") == []
    assert composer.save(subject="My turn")["replaced"] is False


def test_a_save_gives_its_place_back_however_it_ends(composer: Composer) -> None:
    for _ in range(USER_UPLOADS + 1):
        assert composer.post_draft(ref="garbage").status_code == 400
        malformed = composer.client.post(
            f"{MAIL}/drafts",
            content=b"--x\r\nno end",
            headers={"Content-Type": "multipart/form-data; boundary=x"},
        )
        assert malformed.status_code in (400, 422)
    assert composer.save(subject="Still free")["replaced"] is False


def test_the_spool_is_closed_before_the_save_runs(
    composer: Composer, monkeypatch: pytest.MonkeyPatch
) -> None:
    spooled: list[Any] = []
    real_read = UploadFile.read
    real_save = service.save_draft

    async def recorded(upload: UploadFile, size: int = -1) -> bytes:
        spooled.append(upload.file)
        return await real_read(upload, size)

    def checked(*args: Any, **kwargs: Any) -> Any:
        assert [file.closed for file in spooled] == [True]
        return real_save(*args, **kwargs)

    monkeypatch.setattr(UploadFile, "read", recorded)
    monkeypatch.setattr(service, "save_draft", checked)
    saved = composer.save(files=(("notes.pdf", PDF, "application/pdf"),))
    assert [part["name"] for part in saved["parts"]] == ["notes.pdf"]


def designed_eml(to: str) -> bytes:
    """A designed message as a builder exports it: mixed(alternative(text, related(html, image)),
    a PDF), with a script and a remote image to remove."""
    message = EmailMessage()
    message["From"] = "Studio <studio@elsewhere.example>"
    message["To"] = to
    message["Subject"] = "Spring news"
    message["DKIM-Signature"] = "v=1; d=elsewhere.example; b=abc"
    message.set_content("Spring news, in text.")
    message.add_alternative(
        '<p>Spring <img src="cid:logo" alt="Logo"><img src="https://track.example/p.gif">'
        "<script>steal()</script></p>",
        subtype="html",
    )
    related = message.get_payload()[1]
    related.add_related(PNG, "image", "png", cid="<logo>", disposition="inline")
    message.add_attachment(PDF, "application", "pdf", filename="terms.pdf")
    return message.as_bytes()


def mime_shape(message: EmailMessage) -> object:
    if message.is_multipart():
        return (message.get_content_type(), [mime_shape(p) for p in message.iter_parts()])
    return message.get_content_type()


def post_import(composer: Composer, mode: str, draft: dict[str, Any], *parts: Any) -> Any:
    fields = {"account": 1, "compose_id": str(uuid.uuid4()), **draft}
    return composer.client.post(
        f"{MAIL}/drafts",
        params={"import": mode},
        files=[("draft", (None, json.dumps(fields))), *parts],
    )


def test_an_imported_eml_is_stored_as_built_and_sends_unchanged_in_structure(
    composer: Composer,
) -> None:
    to = stranger()
    source = designed_eml(f"Ana <{to}>")
    response = post_import(composer, "eml", {}, ("eml", ("news.eml", source, "message/rfc822")))
    assert response.status_code == 201, response.text
    imported = response.json()
    assert [part["name"] for part in imported["parts"]] == ["terms.pdf"]
    assert [part["content_id"] for part in imported["inline"]] == ["logo"]
    findings = {finding["code"]: finding for finding in imported["findings"]}
    assert set(findings) == {"removed_scripts", "removed_images"}
    assert findings["removed_scripts"]["count"] == 1
    assert findings["removed_scripts"]["text"] == "1 script or javascript: link was removed."

    draft = composer.read(imported["ref"])
    assert (draft["designed"], draft["lossy"]) == (True, False)
    assert (draft["from"], draft["to"], draft["subject"]) == (
        ME,
        [address(to, "Ana")],
        "Spring news",
    )
    assert draft["text"].strip() == "Spring news, in text."
    assert '<img src="cid:logo" alt="Logo">' in draft["html"]
    [stored] = composer.contents("Drafts")
    assert b"DKIM-Signature" not in stored.source
    assert b"studio@elsewhere.example" not in stored.source
    assert b"X-Mailroom-Draft: 1; designed=images.1-scripts.1" in stored.source

    checked = composer.client.get(f"{MAIL}/drafts/{imported['ref']}/findings")
    assert checked.status_code == 200, checked.text
    assert checked.json()["findings"] == imported["findings"]

    assert composer.sent(imported["ref"])["state"] == "sent"
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    [delivered] = smtp.delivered_to(to)
    wire = parsed(delivered.raw)
    assert mime_shape(wire) == mime_shape(parsed(source))
    assert "X-Mailroom-Draft" not in wire
    assert wire["From"] == f"Me <{ME}>"
    [image] = [part for part in wire.walk() if part["Content-ID"] == "<logo>"]
    assert image.get_content() == PNG
    assert [part.get_content() for part in wire.iter_attachments()] == [PDF]
    assert "steal" not in delivered.raw.decode()
    assert composer.contents("Drafts") == []
    [filed] = composer.contents("Sent")
    assert mime_shape(parsed(filed.source)) == mime_shape(parsed(source))


def test_an_imported_html_file_takes_its_files_and_its_fields_from_the_request(
    composer: Composer,
) -> None:
    response = post_import(
        composer,
        "html",
        {
            "from": ALIAS,
            "to": [address("ada@example.org")],
            "subject": "Designed",
            "content_ids": [None],
        },
        ("html", (None, b'<p>Hi <img src="images/logo.png"><img src="cid:gone" alt="g"></p>')),
        ("files[]", ("logo.png", PNG, "image/png")),
        ("files[]", ("terms.pdf", PDF, "application/pdf")),
    )
    assert response.status_code == 201, response.text
    imported = response.json()
    assert [part["content_id"] for part in imported["inline"]] == ["logo.png"]
    assert [part["name"] for part in imported["parts"]] == ["terms.pdf"]
    assert [f["code"] for f in imported["findings"]] == [
        "text_derived",
        "image_without_alt",
        "cid_without_part",
    ]
    assert imported["findings"][2]["items"] == ["gone"]
    draft = composer.read(imported["ref"])
    assert (draft["from"], draft["subject"], draft["designed"]) == (ALIAS, "Designed", True)
    assert draft["text"].strip() == "Hi"


def test_an_imported_draft_is_replaced_only_by_another_import(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    first = post_import(
        composer, "html", {"compose_id": compose_id}, ("html", (None, b"<p>One</p>"))
    ).json()
    refused = composer.post_draft(compose_id=compose_id, ref=first["ref"], text="Edited")
    assert detail(refused) == (400, "invalid_argument")
    assert "import it again" in refused.json()["detail"]["message"]
    second = post_import(
        composer,
        "html",
        {"compose_id": compose_id, "ref": first["ref"]},
        ("html", (None, b"<p>Two</p>")),
    ).json()
    assert second["replaced"] is True
    [stored] = composer.contents("Drafts")
    assert b"Two" in stored.source


def test_an_import_keeps_the_thread_of_the_draft_it_replaces_but_not_a_reply(
    composer: Composer,
) -> None:
    original = composer.seed(mime("Notes", sender="ada@example.org", to=ME, text="Hi"))
    compose_id = str(uuid.uuid4())
    reply = composer.save(
        compose_id=compose_id, answers=original, to=[address(stranger())], text="Thanks"
    )
    refused = post_import(
        composer,
        "html",
        {"compose_id": compose_id, "ref": reply["ref"]},
        ("html", (None, b"<p>Designed</p>")),
    )
    assert detail(refused) == (400, "invalid_argument")
    assert len(composer.contents("Drafts")) == 1

    elsewhere = composer.seed(
        mime("Re: Notes", to="ada@example.org", text="Draft", in_reply_to="<notes@example.org>"),
        "Drafts",
        ("\\Draft",),
    )
    imported = post_import(
        composer, "html", {"ref": elsewhere}, ("html", (None, b"<p>Designed</p>"))
    ).json()
    assert imported["replaced"] is True
    [stored] = [m for m in composer.contents("Drafts") if b"Designed" in m.source]
    assert parsed(stored.source)["In-Reply-To"] == "<notes@example.org>"


def test_an_imported_draft_is_addressed_again_as_built(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    eml = ("eml", ("news.eml", designed_eml("ada@example.org"), "message/rfc822"))
    first = post_import(composer, "eml", {"compose_id": compose_id}, eml).json()
    [before] = composer.contents("Drafts")
    to = stranger()
    response = post_import(
        composer,
        "kept",
        {
            "compose_id": compose_id,
            "ref": first["ref"],
            "from": ALIAS,
            "to": [address(to, "Bo")],
            "subject": "Spring news, again",
        },
    )
    assert response.status_code == 201, response.text
    kept = response.json()
    assert kept["replaced"] is True
    assert kept["findings"] == first["findings"]
    assert [part["name"] for part in kept["parts"]] == ["terms.pdf"]
    [after] = composer.contents("Drafts")

    def body(source: bytes) -> bytes:
        return source.partition(b"\r\n\r\n")[2]

    assert body(after.source) == body(before.source)
    assert b"X-Mailroom-Draft: 1; designed=images.1-scripts.1" in after.source
    draft = composer.read(kept["ref"])
    assert (draft["from"], draft["to"], draft["subject"], draft["designed"]) == (
        ALIAS,
        [address(to, "Bo")],
        "Spring news, again",
        True,
    )


def test_a_gmail_draft_imported_is_checked_tested_and_kept_by_its_all_mail_ref(
    composer: Composer, monkeypatch: pytest.MonkeyPatch
) -> None:
    gmail = GmailMailbox(composer.server, composer.login, monkeypatch)
    compose_id = str(uuid.uuid4())
    eml = ("eml", ("news.eml", designed_eml("ada@example.org"), "message/rfc822"))
    first = post_import(composer, "eml", {"compose_id": compose_id}, eml).json()
    ref = gmail.listed()

    findings = composer.client.get(f"{MAIL}/drafts/{ref}/findings")
    assert findings.status_code == 200, findings.text
    assert findings.json()["findings"] == first["findings"]
    test = composer.client.post(f"{MAIL}/drafts/{ref}/test", json={"test_id": str(uuid.uuid4())})
    assert test.status_code == 202, test.text
    composer.settled()

    kept = post_import(composer, "kept", {"compose_id": compose_id, "ref": ref, "subject": "Again"})

    assert kept.status_code == 201, kept.text
    assert kept.json()["replaced"] is True
    assert [message.subject for message in composer.contents("Drafts")] == ["Again"]


def test_only_an_imported_draft_is_kept_as_built(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())
    plain = composer.save(compose_id=compose_id, subject="Plain", text="Hi")
    refused = post_import(composer, "kept", {"compose_id": compose_id, "ref": plain["ref"]})
    assert detail(refused) == (409, "not_as_built")
    assert detail(post_import(composer, "kept", {})) == (400, "invalid_argument")
    html = ("html", (None, b"<p>x</p>"))
    with_html = post_import(composer, "kept", {"compose_id": compose_id, "ref": plain["ref"]}, html)
    assert detail(with_html) == (400, "invalid_argument")
    [stored] = composer.contents("Drafts")
    assert b"Plain" in stored.source


def test_a_test_send_goes_to_the_default_identity_and_leaves_the_draft(
    composer: Composer, audited: Callable[[int], list[AuditRecord]], user: User
) -> None:
    to = stranger()
    subject = f"Spring news {uuid.uuid4().hex}"
    imported = post_import(
        composer,
        "html",
        {"to": [address(to)], "cc": [address(stranger())], "subject": subject},
        ("html", (None, b"<p>Spring</p>")),
    ).json()
    test_id = str(uuid.uuid4())
    response = composer.client.post(
        f"{MAIL}/drafts/{imported['ref']}/test", json={"test_id": test_id}
    )
    assert response.status_code == 202, response.text
    accepted = response.json()
    assert accepted["to"] == ME
    composer.settled()
    assert composer.follow(accepted["send_id"])["state"] == "sent"

    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    [delivered] = [m for m in smtp.delivered_to(ME) if subject in str(parsed(m.raw)["Subject"])]
    wire = parsed(delivered.raw)
    assert wire["Subject"] == f"[Test] {subject}"
    assert wire["To"] == f"Me <{ME}>"
    assert wire["Cc"] is None
    assert "X-Mailroom-Draft" not in wire
    assert wire["Message-ID"] != parsed(composer.contents("Drafts")[0].source)["Message-ID"]
    assert smtp.delivered_to(to) == []
    assert composer.read(imported["ref"])["to"] == [address(to)]
    [record] = [r for r in audited(user.id) if r.detail.get("delivery") == "sent"]
    assert (record.actor, record.action, record.detail["to"]) == ("user", "send", [ME])

    # The same click again answers the send it made; another click is another test.
    again = composer.client.post(f"{MAIL}/drafts/{imported['ref']}/test", json={"test_id": test_id})
    assert again.json()["send_id"] == accepted["send_id"]
    another = composer.client.post(
        f"{MAIL}/drafts/{imported['ref']}/test", json={"test_id": str(uuid.uuid4())}
    )
    assert another.status_code == 202, another.text
    assert another.json()["send_id"] != accepted["send_id"]
    composer.settled()
    tests = [m for m in smtp.delivered_to(ME) if subject in str(parsed(m.raw)["Subject"])]
    assert len(tests) == 2


def test_a_test_send_is_refused_for_what_is_no_draft_of_the_user(composer: Composer) -> None:
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    # Other tests deliver to ME meanwhile: only what carries this test's tag counts.
    tag = uuid.uuid4().hex
    inbox = composer.seed(mime(f"Notes {tag}", sender="ada@example.org", to=ME, text="Hi"))
    compose_id = str(uuid.uuid4())
    first = composer.save(compose_id=compose_id, subject=f"One {tag}", text="Hi")["ref"]
    composer.save(compose_id=compose_id, ref=first, subject=f"Two {tag}", text="Hi")

    def test(ref: str) -> tuple[int, str]:
        response = composer.client.post(
            f"{MAIL}/drafts/{ref}/test", json={"test_id": str(uuid.uuid4())}
        )
        return detail(response)

    assert test(inbox) == (400, "invalid_argument")
    assert test(first)[0] == 404
    assert composer.client.post(f"{MAIL}/drafts/{first}/test", json={}).status_code == 422
    composer.settled()
    assert [m for m in smtp.delivered_to(ME) if tag in str(parsed(m.raw)["Subject"])] == []


def test_a_forged_designed_marker_does_not_keep_html_unsanitised(composer: Composer) -> None:
    forged = composer.seed(
        "From: Ada <ada@example.org>\r\nTo: me@example.org\r\nSubject: Hi\r\n"
        "X-Mailroom-Draft: 1; designed=scripts.1\r\nMIME-Version: 1.0\r\n"
        "Content-Type: text/html; charset=utf-8\r\n\r\n"
        '<p>Hi</p><script>steal()</script><img src="https://track.example/p.gif">\r\n',
        "Drafts",
        ("\\Draft",),
    )
    refused = post_import(composer, "kept", {"ref": forged, "to": [address(stranger())]})
    assert detail(refused) == (409, "not_as_built")
    [stored] = composer.contents("Drafts")
    assert b"ada@example.org" in stored.source


def test_an_import_whose_styles_all_go_is_kept_and_sent(composer: Composer) -> None:
    # A style with nothing the sanitiser keeps used to stay as `style=""`, which the check of a
    # kept draft cleaned away, so the draft could be neither addressed again nor sent.
    to = stranger()
    html = b'<p style="mso-line-height-rule:exactly">Spring</p><p style=";">news</p>'
    compose_id = str(uuid.uuid4())
    imported = post_import(composer, "html", {"compose_id": compose_id}, ("html", (None, html)))
    [stored] = composer.contents("Drafts")
    assert b"style=" not in stored.source
    response = post_import(
        composer,
        "kept",
        {
            "compose_id": compose_id,
            "ref": imported.json()["ref"],
            "to": [address(to)],
            "subject": "Spring",
        },
    )
    assert response.status_code == 201, response.text
    assert composer.sent(response.json()["ref"])["state"] == "sent"


def test_a_draft_an_earlier_import_left_an_empty_style_in_is_still_kept(
    composer: Composer,
) -> None:
    compose_id = str(uuid.uuid4())
    imported = post_import(
        composer,
        "html",
        {"compose_id": compose_id},
        ("html", (None, b'<p style="color:red">Spring</p>')),
    ).json()
    [stored] = composer.contents("Drafts")
    # As the sanitiser of 0.16 stored such a style: emptied, not removed.
    source = stored.source.replace(b'style=3D"color:red"', b'style=3D""')
    source = source.replace(b'style="color:red"', b'style=""')
    assert source != stored.source
    earlier = composer.seed(source.decode(), "Drafts", ("\\Draft",))
    response = post_import(
        composer, "kept", {"compose_id": compose_id, "ref": earlier, "to": [address(stranger())]}
    )
    assert response.status_code == 201, response.text
    assert imported["ref"] != response.json()["ref"]


def test_malformed_imports_are_refused(composer: Composer) -> None:
    eml_part = ("eml", ("news.eml", designed_eml("ada@example.org"), "message/rfc822"))
    for mode, draft, parts in (
        ("eml", {}, ()),
        ("eml", {"content_ids": ["a"]}, (eml_part,)),
        ("html", {}, ()),
        ("html", {"content_ids": ["a"]}, (("html", (None, b"<p>x</p>")),)),
        ("eml", {}, (("eml", ("x.eml", b"", "message/rfc822")),)),
        (
            "html",
            {"content_ids": ["a\nb"]},
            (("html", (None, b"<p>x</p>")), ("files[]", ("logo.png", PNG, "image/png"))),
        ),
    ):
        assert detail(post_import(composer, mode, draft, *parts)) == (400, "invalid_argument")
    assert post_import(composer, "zip", {}, eml_part).status_code == 422
    assert composer.contents("Drafts") == []


def test_a_file_without_a_name_still_saves(composer: Composer) -> None:
    saved = composer.save(files=((" ", b"plain", "text/plain"),))
    assert [part["name"] for part in saved["parts"]] == ["attachment"]


def test_a_declared_size_is_refused_before_reading(composer: Composer) -> None:
    response = composer.client.post(
        f"{MAIL}/drafts",
        content=b"",
        headers={
            "Content-Type": "multipart/form-data; boundary=x",
            "Content-Length": str(30 * 1024 * 1024),
        },
    )
    assert detail(response) == (413, "too_large")
    assert "over its limit" in response.json()["detail"]["message"]


def test_a_body_that_declares_nothing_is_cut_at_the_limit(
    composer: Composer, migrated_engine: Engine, user: User
) -> None:
    composer.set_limits(migrated_engine, user.id, attachment_max_mb=0.001)
    boundary = "x" * 10
    head = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="files[]"; filename="a"\r\n\r\n'
    ).encode()

    def chunks() -> Iterator[bytes]:
        yield head
        for _ in range(12):
            yield b"x" * (512 * 1024)

    response = composer.client.post(
        f"{MAIL}/drafts",
        content=chunks(),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    assert detail(response) == (413, "too_large")


def test_the_attachment_cap_is_clamped_and_listed(
    composer: Composer, migrated_engine: Engine, user: User
) -> None:
    [account] = composer.client.get("/api/v1/accounts").json()
    assert account["attachment_max_mb"] == 10
    assert account["max_recipients"] == 10
    assert [identity["address"] for identity in account["identities"]] == [ME, ALIAS]
    assert account["identities"][0]["default"] is True

    composer.set_limits(migrated_engine, user.id, attachment_max_mb=100.0, max_recipients=3)
    [account] = composer.client.get("/api/v1/accounts").json()
    assert account["attachment_max_mb"] == 25
    assert account["max_recipients"] == 3
    ctx = app_context(composer.application.state)
    assert ctx is not None
    assert service.upload_limit(ctx, user.id) == (25 + 5) * 1024 * 1024


def test_sending_delivers_files_and_removes_the_draft(
    composer: Composer, audited: Callable[[int], list[AuditRecord]], user: User
) -> None:
    original = composer.seed(
        mime("Notes", sender="ada@example.org", to=ME, message_id="<one@example.org>", text="Hi")
    )
    to, bcc = stranger(), stranger()
    compose_id = str(uuid.uuid4())
    ref = composer.save(
        compose_id=compose_id,
        answers=original,
        to=[address(to, "To")],
        bcc=[address(bcc)],
        subject="Re: Notes",
        text="Thanks",
        files=(("notes.pdf", PDF, "application/pdf"),),
    )["ref"]

    result = composer.sent(ref)

    assert result["state"] == "sent"
    assert result["code"] is None
    assert result["filed"] is True
    assert result["settled"] is True
    assert result["rejected"] == result["notes"] == result["note_codes"] == []
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    [delivered] = smtp.delivered_to(to)
    wire = parsed(delivered.raw)
    assert "X-Mailroom-Draft" not in wire
    assert wire["In-Reply-To"] == "<one@example.org>"
    assert wire["Message-ID"] == f"<{compose_id}@example.org>"
    assert [part.get_filename() for part in wire.iter_attachments()] == ["notes.pdf"]
    assert len(smtp.delivered_to(bcc)) == 1

    assert composer.contents("Drafts") == []
    [filed] = composer.contents("Sent")
    assert "\\Seen" in filed.flags
    assert parsed(filed.source)["Bcc"] == bcc
    assert "X-Mailroom-Draft" not in parsed(filed.source)
    inbox = composer.client.get(f"{MAIL}/messages/{original}").json()
    assert inbox["flags"]["answered"] is True

    # The web's draft saves are the user typing: only the send is recorded, its draft's removal
    # with it.
    records = audited(user.id)
    assert {(record.actor, record.action) for record in records} == {("user", "send")}
    [delivered_record] = [r for r in records if r.detail.get("delivery") == "sent"]
    assert delivered_record.result == "ok"
    assert delivered_record.detail["filed"] is True
    assert delivered_record.detail["bcc"] == [bcc]
    assert "subject" not in delivered_record.detail
    assert any(r.detail.get("removed") == "expunged" for r in records)

    # A retry reads the draft before it reaches the key, and the send removed it.
    assert detail(composer.post_send(ref)) == (404, "not_found")
    assert len(smtp.delivered_to(to)) == 1


def test_the_route_sends_as_the_user_and_no_caller_can_leave_that_out() -> None:
    """``by`` waives the send mode, so a caller has to say who it is."""
    by = inspect.signature(service.send_draft).parameters["by"]
    assert by.kind is inspect.Parameter.KEYWORD_ONLY
    assert by.default is inspect.Parameter.empty


def test_drafts_mode_limits_agents_not_the_user(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    fields = account_fields(composer)
    fields.pop("password")
    changed = composer.client.put(
        "/api/v1/accounts/1",
        json=fields | {"send_mode": "drafts", "smtp": smtp_endpoint(smtp_server)},
    )
    assert changed.status_code == 200, changed.text
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Mine", text="Hello")["ref"]
    assert composer.sent(ref)["state"] == "sent"
    assert len(smtp_server.delivered_to(to)) == 1


def test_off_refuses_everything_that_writes(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    ref = composer.save(to=[address(stranger())], subject="Mine", text="Hello")["ref"]
    original = composer.seed(mime("Notes", text="Hi"))
    fields = account_fields(composer)
    fields.pop("password")
    changed = composer.client.put(
        "/api/v1/accounts/1",
        json=fields | {"send_mode": "off", "smtp": smtp_endpoint(smtp_server)},
    )
    assert changed.status_code == 200, changed.text

    refused = (409, "send_disabled")
    assert detail(composer.post_send(ref)) == refused
    tested = composer.client.post(f"{MAIL}/drafts/{ref}/test", json={"test_id": "t1"})
    assert detail(tested) == refused
    assert detail(composer.post_draft(ref=ref, text="More")) == refused
    assert detail(composer.client.delete(f"{MAIL}/drafts/{ref}")) == refused
    assert (
        detail(
            composer.client.post(f"{MAIL}/drafts/prefill", json={"ref": original, "mode": "reply"})
        )
        == refused
    )
    assert composer.read(ref)["subject"] == "Mine"
    assert len(composer.contents("Drafts")) == 1


def test_a_retried_send_delivers_once(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Once", text="Hello")["ref"]
    real = gate.deliver
    entered = threading.Event()
    release = threading.Event()

    def held_back(*args: Any) -> Any:
        entered.set()
        assert release.wait(30)
        return real(*args)

    monkeypatch.setattr(gate, "deliver", held_back)
    first = composer.post_send(ref)
    assert first.status_code == 202
    assert entered.wait(10)
    second = composer.post_send(ref)
    assert second.status_code == 202
    assert second.json() == first.json()
    assert composer.follow(first.json()["send_id"])["state"] == "sending"
    assert composer.read(ref)["send"] == {
        "send_id": first.json()["send_id"],
        "state": "sending",
        "code": None,
    }
    release.set()
    composer.settled()
    assert composer.follow(first.json()["send_id"])["state"] == "sent"
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_sent_key_replays_and_a_leftover_draft_goes_nowhere(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Removing the draft failed, so it is still there to be sent again: the message has gone,
    says so, and does not go twice."""
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Once", text="Hello")["ref"]

    monkeypatch.setattr("mailroom_core.send.gate.try_remove_draft", lambda *_args: "failed")
    result = composer.sent(ref)
    assert result["state"] == "sent"
    assert result["filed"] is True
    assert result["notes"] == ["The draft could not be removed from Drafts."]
    assert result["note_codes"] == ["draft_not_removed"]
    assert len(composer.contents("Drafts")) == 1
    assert len(composer.contents("Sent")) == 1

    replayed = composer.post_send(ref)
    assert replayed.status_code == 200
    assert replayed.json() == result
    assert composer.read(ref)["send"]["state"] == "sent"
    assert len(smtp_server.delivered_to(to)) == 1


def test_nothing_after_delivery_makes_it_a_failure(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Once", text="Hello")["ref"]

    def broken(*_args: Any) -> None:
        msg = "boom"
        raise RuntimeError(msg)

    monkeypatch.setattr(gate, "file_sent", broken)
    monkeypatch.setattr(gate, "settle_draft", broken)
    result = composer.sent(ref)
    assert result["state"] == "sent"
    assert result["filed"] is False
    assert result["settled"] is True
    assert result["notes"] == [
        "Sent, but not filed in Sent.",
        "The draft was kept as the only copy of the message.",
    ]
    assert result["note_codes"] == ["draft_kept"]
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_settling_step_that_breaks_after_filing_only_leaves_the_draft(
    composer: Composer, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref = composer.save(to=[address(stranger())], subject="Once", text="Hello")["ref"]
    original = composer.seed(mime("Notes", sender="ada@example.org", to=ME, text="Hi"))
    reply = composer.save(answers=original, to=[address(stranger())], text="Thanks")["ref"]

    def broken(*_args: Any, **_kwargs: Any) -> None:
        msg = "boom"
        raise RuntimeError(msg)

    monkeypatch.setattr(gate, "settle_draft", broken)
    result = composer.sent(ref)
    assert result["filed"] is True
    assert result["notes"] == ["The draft could not be removed from Drafts."]
    assert result["note_codes"] == ["draft_not_removed"]

    answered = composer.sent(reply)
    assert answered["note_codes"] == ["original_not_marked", "draft_not_removed"]
    assert len(answered["notes"]) == 2


def test_a_send_that_was_not_filed_keeps_its_draft_and_still_answers(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The draft is then the only copy of the message in the account."""
    original = composer.seed(mime("Notes", sender="ada@example.org", to=ME, text="Hi"))
    to = stranger()
    ref = composer.save(answers=original, to=[address(to)], subject="Re: Notes", text="Thanks")[
        "ref"
    ]

    monkeypatch.setattr(gate, "file_sent", lambda *_args: False)
    result = composer.sent(ref)

    assert result["state"] == "sent"
    assert result["filed"] is False
    assert result["notes"] == [
        "Sent, but not filed in Sent.",
        "The draft was kept as the only copy of the message.",
    ]
    assert result["note_codes"] == ["draft_kept"]
    assert len(composer.contents("Drafts")) == 1
    inbox = composer.client.get(f"{MAIL}/messages/{original}").json()
    assert inbox["flags"]["answered"] is True

    replayed = composer.post_send(ref)
    assert replayed.status_code == 200
    assert replayed.json() == result
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_send_is_settled_only_once_all_its_notes_are_in(
    composer: Composer, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref = composer.save(to=[address(stranger())], subject="Once", text="Hello")["ref"]
    real = gate.settle_draft
    entered = threading.Event()
    release = threading.Event()

    def held_back(*args: Any, **kwargs: Any) -> Any:
        entered.set()
        assert release.wait(30)
        return real(*args, **kwargs)

    monkeypatch.setattr(gate, "settle_draft", held_back)
    response = composer.post_send(ref)
    assert response.status_code == 202
    assert entered.wait(10)
    during = composer.follow(response.json()["send_id"])
    assert during["state"] == "sent"
    assert during["settled"] is False
    release.set()
    composer.settled()
    assert composer.follow(response.json()["send_id"])["settled"] is True


def test_a_deadline_after_delivery_only_loses_the_filing(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The step is refused by ``_Stoppable``, the way a slow server would have it, and a message
    that has gone stays sent."""
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Once", text="Hello")["ref"]
    pool = composer.application.state.mail_pool
    real_deliver = gate.deliver
    real_filing = gate.file_sent

    def delivered(*args: Any) -> Any:
        sent = real_deliver(*args)
        monkeypatch.setattr(pool, "deadline_seconds", 0.05)
        return sent

    filed = threading.Event()

    def slow_filing(*args: Any) -> bool:
        time.sleep(0.3)
        try:
            return real_filing(*args)
        finally:
            filed.set()

    monkeypatch.setattr(gate, "deliver", delivered)
    monkeypatch.setattr(gate, "file_sent", slow_filing)
    response = composer.post_send(ref)
    assert response.status_code == 202
    composer.settled()
    # The filing given up on still runs to its end, writing its audit record; not during a request
    # below, whose session would then seem to take a second connection.
    assert filed.wait(30)
    monkeypatch.setattr(pool, "deadline_seconds", 30.0)
    result = composer.follow(response.json()["send_id"])
    assert result["state"] == "sent"
    assert result["filed"] is False
    assert "Sent, but not filed in Sent." in result["notes"]
    assert composer.contents("Sent") == []
    assert len(composer.contents("Drafts")) == 1
    assert len(smtp_server.delivered_to(to)) == 1


def test_filing_may_wait_past_the_deadline_for_the_servers_own_copy(
    composer: Composer, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref = composer.save(to=[address(stranger())], subject="Once", text="Hello")["ref"]
    pool = composer.application.state.mail_pool
    real_deliver = gate.deliver

    def delivered(*args: Any) -> Any:
        sent = real_deliver(*args)
        monkeypatch.setattr(pool, "deadline_seconds", 0.05)
        return sent

    def slow_filing(*_args: Any) -> bool:
        time.sleep(0.3)
        monkeypatch.setattr(pool, "deadline_seconds", 30.0)
        return True

    monkeypatch.setattr(gate, "server_may_file", lambda _account: True)
    monkeypatch.setattr(gate, "deliver", delivered)
    monkeypatch.setattr(gate, "file_sent", slow_filing)
    response = composer.post_send(ref)
    assert response.status_code == 202
    composer.settled()
    assert composer.follow(response.json()["send_id"])["filed"] is True


def test_a_stale_sending_reads_unknown_and_resends_only_when_confirmed(
    composer: Composer, smtp_server: SmtpTestServer, migrated_engine: Engine, user: User
) -> None:
    """A restart during a send leaves it ``sending``, with nobody working on it."""
    to = stranger()
    compose_id = str(uuid.uuid4())
    ref = composer.save(compose_id=compose_id, to=[address(to)], subject="Lost", text="Hello")[
        "ref"
    ]
    long_ago = datetime.now(UTC) - SEND_CEILING - timedelta(seconds=1)
    store = user_store(migrated_engine, user.id)
    send_id = str(store.claim_send(f"1/{compose_id}", 1, 20, now=long_ago).send.id)

    assert composer.follow(send_id) == {
        "send_id": send_id,
        "state": "unknown",
        "code": None,
        "filed": None,
        "rejected": [],
        "notes": [],
        "note_codes": [],
        "settled": False,
    }
    assert composer.read(ref)["send"] == {"send_id": send_id, "state": "unknown", "code": None}
    refused = composer.post_send(ref)
    assert detail(refused) == (409, "delivery_unknown")
    assert refused.json()["detail"]["message"] == (
        "Delivery could not be confirmed: the message may already have gone out, so it was not "
        "sent again."
    )
    assert smtp_server.delivered_to(to) == []
    assert len(composer.contents("Drafts")) == 1

    assert composer.sent(ref, confirm_resend=True)["state"] == "sent"
    assert len(smtp_server.delivered_to(to)) == 1


def test_a_dropped_line_after_data_is_unknown(stubbed: Composer) -> None:
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        ref = stubbed.save(to=[address(stranger())], subject="Maybe", text="Hello")["ref"]
        result = stubbed.sent(ref)
        assert result["state"] == "unknown"
        assert result["code"] is None
        assert result["filed"] is None
        assert len(stubbed.contents("Drafts")) == 1
        assert stubbed.contents("Sent") == []
        assert detail(stubbed.post_send(ref)) == (409, "delivery_unknown")
        assert len(stub.messages) == 1


def test_a_refusal_is_failed_and_can_go_again(stubbed: Composer) -> None:
    with SmtpStub(end_reply=b"554 no\r\n") as stub:
        point_at(stubbed, stub)
        ref = stubbed.save(to=[address(stranger())], subject="No", text="Hello")["ref"]
        result = stubbed.sent(ref)
        assert result["state"] == "failed"
        assert result["code"] == "server_error"
        assert len(stubbed.contents("Drafts")) == 1
        assert stubbed.read(ref)["send"]["state"] == "failed"
    with SmtpStub() as stub:
        point_at(stubbed, stub)
        again = stubbed.sent(ref)
        assert again["state"] == "sent"
        assert again["send_id"] == result["send_id"]
        assert len(stub.messages) == 1


def test_partly_refused_recipients_are_reported(stubbed: Composer) -> None:
    good, bad = stranger(), stranger()
    with SmtpStub(refuse=[bad]) as stub:
        point_at(stubbed, stub)
        ref = stubbed.save(to=[address(good), address(bad)], subject="Some", text="Hello")["ref"]
        result = stubbed.sent(ref)
        assert result["state"] == "sent"
        assert result["rejected"] == [bad]


def test_a_full_runner_is_busy_before_anything_is_claimed(
    composer: Composer, smtp_server: SmtpTestServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    to = stranger()
    compose_id = str(uuid.uuid4())
    ref = composer.save(compose_id=compose_id, to=[address(to)], subject="Wait", text="Hello")[
        "ref"
    ]
    runner: SendRunner = composer.application.state.send_runner
    with monkeypatch.context() as held:
        held.setattr(runner, "_per_user", 0)
        assert detail(composer.post_send(ref)) == (429, "busy")
    assert composer.read(ref)["send"] is None
    assert composer.sent(ref)["state"] == "sent"
    assert len(smtp_server.delivered_to(to)) == 1


def test_the_hourly_limit_is_refused_before_smtp(
    composer: Composer,
    smtp_server: SmtpTestServer,
    migrated_engine: Engine,
    user: User,
    sessions: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The time it names is in the user's zone."""
    monkeypatch.setattr(composer.application.state, "session_maker", sessions)
    composer.set_limits(migrated_engine, user.id, send_per_hour=1)
    zone = {"time_zone": "Pacific/Kiritimati"}
    assert composer.client.put("/api/v1/auth/me/time-zone", json=zone).status_code == 200
    first, second = stranger(), stranger()
    ref = composer.save(to=[address(first)], subject="One", text="Hello")["ref"]
    assert composer.sent(ref)["state"] == "sent"
    ref = composer.save(to=[address(second)], subject="Two", text="Hello")["ref"]
    refused = composer.post_send(ref)
    assert detail(refused) == (429, "rate_limited")
    message = refused.json()["detail"]["message"]
    when = re.search(
        r"the next send is possible at (\d{4}-\d\d-\d\d \d\d:\d\d) \(Pacific/Kiritimati\)\.",
        message,
    )
    assert when is not None, message
    local = datetime.strptime(when[1], "%Y-%m-%d %H:%M").replace(
        tzinfo=ZoneInfo("Pacific/Kiritimati")
    )
    assert abs(local - (datetime.now(UTC) + timedelta(hours=1))) < timedelta(minutes=5)
    assert smtp_server.delivered_to(second) == []


def test_a_stored_draft_with_a_bad_address_is_refused_by_the_contract(composer: Composer) -> None:
    ref = composer.seed(
        mime("Elsewhere", sender=f"Me <{ME}>", to="root@localhost", text="x"),
        "Drafts",
        ("\\Draft",),
    )
    assert detail(composer.post_send(ref)) == (422, "recipient_refused")


def test_another_users_refs_parts_and_sends_are_not_found(
    composer: Composer,
    smtp_server: SmtpTestServer,
    db_session: Session,
    imap_server: ImapTestServer,
) -> None:
    to = stranger()
    ref = composer.save(to=[address(to)], subject="Mine", text="Hello")["ref"]
    attached = composer.seed(
        mime(
            "Notes",
            text="Hello",
            attachments=[MimeAttachment("notes.pdf", "application/pdf", PDF)],
        )
    )
    send_id = composer.sent(composer.save(to=[address(to)], subject="Sent")["ref"])["send_id"]

    bob = create_user(db_session, "bob", PASSWORD)
    composer.client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, bob))
    login = imap_server.unique_user("bob")
    create_folders(imap_server, login, "Drafts", "Sent", "Trash")
    theirs = Composer(composer.client, imap_server, login, composer.application)
    add_account(theirs, "home", smtp=smtp_endpoint(smtp_server))

    gone = (404, "not_found")
    client = composer.client
    assert detail(client.get(f"{MAIL}/drafts/{ref}")) == gone
    assert detail(client.delete(f"{MAIL}/drafts/{ref}")) == gone
    assert detail(client.post(f"{MAIL}/drafts/{ref}/send", json={})) == gone
    assert detail(client.post(f"{MAIL}/drafts/{ref}/test", json={"test_id": "t1"})) == gone
    assert detail(client.post(f"{MAIL}/drafts/prefill", json={"ref": ref, "mode": "reply"})) == gone
    assert detail(client.get(f"{MAIL}/messages/{attached}/parts/2")) == gone
    assert detail(client.get(f"{MAIL}/sends/{send_id}")) == gone
    assert detail(client.get(f"{MAIL}/sends/not-a-number")) == gone
    assert detail(client.get(f"{MAIL}/sends/99999999999999999999")) == gone
    assert (
        detail(
            client.get(
                f"{MAIL}/drafts/find", params={"account": 1, "compose_id": str(uuid.uuid4())}
            )
        )
        == gone
    )
    own = {"account": 2}
    assert detail(theirs.post_draft(account=1)) == gone
    assert detail(theirs.post_draft(**own, ref=ref)) == gone
    assert detail(theirs.post_draft(**own, answers=attached)) == gone
    assert detail(theirs.post_draft(**own, keep=[{"ref": attached, "part": "2"}])) == gone
    assert theirs.contents("Drafts") == []
    assert len(smtp_server.delivered_to(to)) == 1


HOME = "home@example.org"


def add_home(composer: Composer, smtp: dict[str, Any], **changes: Any) -> str:
    """A second account, ``2``, of its own mailbox: its login."""
    login = composer.server.unique_user("home")
    create_folders(composer.server, login, "Drafts", "Sent", "Trash")
    identities = [{"address": HOME, "name": "Home"}]
    add_account(composer, "home", login=login, identities=identities, smtp=smtp, **changes)
    return login


def test_a_draft_moves_to_the_account_it_is_saved_in(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    home = add_home(composer, smtp_endpoint(smtp_server))
    to, compose_id = stranger(), str(uuid.uuid4())
    first = composer.save(
        compose_id=compose_id, subject="Plan", files=(("a.pdf", b"%PDF-1.4 x", "application/pdf"),)
    )
    keep = [{"ref": first["ref"], "part": first["parts"][0]["part"]}]

    moved = composer.save(
        account=2, compose_id=compose_id, ref=first["ref"], to=[address(to)], keep=keep
    )

    assert moved["replaced"] is True
    assert composer.contents("Drafts") == []
    draft = composer.read(moved["ref"])
    assert (draft["account"], draft["from"], draft["compose_id"]) == (2, HOME, compose_id)
    assert [part["name"] for part in draft["parts"]] == ["a.pdf"]
    assert composer.sent(moved["ref"])["filed"] is True
    assert len(folder_contents(composer.server, home, "Sent")) == 1
    assert composer.contents("Sent") == []
    [delivered] = smtp_server.delivered_to(to)
    assert parsed(delivered.raw)["From"] == f"Home <{HOME}>"


def test_a_reply_sent_from_another_account_threads_and_marks_its_original(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    add_home(composer, smtp_endpoint(smtp_server))
    original = composer.seed(mime("Dinner", message_id="<dinner@example.org>", text="At 8?"))
    to = stranger()
    ref = composer.save(account=2, answers=original, to=[address(to)], text="Yes")["ref"]
    assert composer.read(ref)["answers"] == original

    sent = composer.sent(ref)

    assert (sent["state"], sent["notes"]) == ("sent", [])
    [delivered] = smtp_server.delivered_to(to)
    assert parsed(delivered.raw)["In-Reply-To"] == "<dinner@example.org>"
    [answered] = composer.contents("INBOX")
    assert "\\Answered" in answered.flags


def test_a_draft_whose_send_is_unknown_does_not_move(stubbed: Composer) -> None:
    """Its key names its account: in another one it would be free to go out again."""
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        add_home(stubbed, stub.smtp())
        compose_id = str(uuid.uuid4())
        ref = stubbed.save(compose_id=compose_id, to=[address(stranger())], text="x")["ref"]
        assert stubbed.sent(ref)["state"] == "unknown"

        refused = stubbed.post_draft(account=2, compose_id=compose_id, ref=ref, text="x")

        assert detail(refused) == (409, "draft_not_editable")
        assert len(stubbed.contents("Drafts")) == 1


def test_a_draft_sent_from_one_account_is_not_sent_again_from_another(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    """A composer still open on it in another tab, its From changed once the draft has gone."""
    add_home(composer, smtp_endpoint(smtp_server))
    to, compose_id = stranger(), str(uuid.uuid4())
    body = {"compose_id": compose_id, "to": [address(to)], "text": "x"}
    ref = composer.save(**body)["ref"]
    sent = composer.sent(ref)

    for gone in (ref, None):
        refused = composer.post_draft(account=2, ref=gone, **body)
        assert detail(refused) == (409, "draft_not_editable")
        assert refused.json()["detail"]["send"]["send_id"] == sent["send_id"]
    assert len(smtp_server.delivered_to(to)) == 1


@pytest.mark.parametrize("state", ["sent", "unknown"])
def test_a_copy_a_move_left_behind_is_not_sent_after_the_moved_one(
    stubbed: Composer, smtp_server: SmtpTestServer, state: str
) -> None:
    to, compose_id = stranger(), str(uuid.uuid4())
    with SmtpStub(end_reply=HANG_UP) as stub:
        home = add_home(stubbed, smtp_endpoint(smtp_server) if state == "sent" else stub.smtp())
        body = {"compose_id": compose_id, "to": [address(to)], "text": "x"}
        left_ref = stubbed.save(**body)["ref"]
        moved = stubbed.save(account=2, **body)
        assert stubbed.sent(moved["ref"])["state"] == state

        refused = stubbed.post_send(left_ref)

        if state == "sent":
            assert detail(refused) == (409, "draft_not_editable")
            assert len(smtp_server.delivered_to(to)) == 1
            assert len(folder_contents(stubbed.server, home, "Sent")) == 1
        else:
            assert detail(refused) == (409, "delivery_unknown")
            assert stubbed.sent(left_ref, confirm_resend=True)["state"] == "sent"


def test_a_reply_is_saved_while_the_account_of_its_original_cannot_be_used(
    composer: Composer, smtp_server: SmtpTestServer, migrated_engine: Engine
) -> None:
    add_home(composer, smtp_endpoint(smtp_server))
    original = composer.seed(mime("Dinner", message_id="<dinner@example.org>", text="At 8?"))
    reply = {"account": 2, "compose_id": str(uuid.uuid4()), "answers": original}
    ref = composer.save(**reply, text="Yes")["ref"]
    with migrated_engine.begin() as connection:
        connection.execute(text("delete from core.account_secrets where account_id = 1"))

    ref = composer.save(**reply, ref=ref, text="Yes, at 8")["ref"]
    assert composer.read(ref)["answers"] == original

    assert composer.client.delete("/api/v1/accounts/1").status_code < 300
    ref = composer.save(**reply, ref=ref, text="Yes, at 9")["ref"]
    assert composer.read(ref)["text"].strip() == "Yes, at 9"


def test_an_edit_beyond_whose_reach_the_original_is_keeps_it(
    composer: Composer, smtp_server: SmtpTestServer, user: User
) -> None:
    add_home(composer, smtp_endpoint(smtp_server))
    original = composer.seed(mime("Dinner", message_id="<dinner@example.org>", text="At 8?"))
    compose_id = str(uuid.uuid4())
    ref = composer.save(account=2, compose_id=compose_id, answers=original, text="Yes")["ref"]
    ctx = app_context(composer.application.state)
    assert ctx is not None
    narrow = ctx.within(Reach(frozenset({2})))
    assert service.read_draft(narrow, user.id, ref).draft.answers is None

    fields = service.DraftFields(account=2, compose_id=compose_id, ref=ref, text="No")
    saved = service.save_draft(narrow, user.id, fields)

    assert composer.read(format_ref(saved.ref))["answers"] == original


def test_a_draft_does_not_leave_an_account_that_is_off(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    add_home(composer, smtp_endpoint(smtp_server))
    compose_id = str(uuid.uuid4())
    ref = composer.save(compose_id=compose_id, text="x")["ref"]
    fields = account_fields(composer) | {"send_mode": "off", "smtp": smtp_endpoint(smtp_server)}
    fields.pop("password")
    assert composer.client.put("/api/v1/accounts/1", json=fields).status_code == 200
    refused = composer.post_draft(account=2, compose_id=compose_id, ref=ref, text="x")
    assert detail(refused) == (409, "send_disabled")
    assert len(composer.contents("Drafts")) == 1


def test_a_header_naming_an_account_that_is_not_the_users_is_left_out(composer: Composer) -> None:
    elsewhere = format_ref(MessageRef(99, "INBOX", 1, 1))
    raw = mime("By hand").replace(
        "MIME-Version", f"X-Mailroom-Draft: 1; answers={elsewhere}\r\nMIME-Version", 1
    )
    assert composer.read(composer.seed(raw, "Drafts"))["answers"] is None
    assert detail(composer.post_draft(answers=elsewhere)) == (404, "not_found")


@pytest.mark.parametrize("mode", ["direct", "off"])
def test_a_reply_goes_from_the_account_its_original_was_sent_to(
    composer: Composer, smtp_server: SmtpTestServer, mode: str
) -> None:
    """Mail to the home address, forwarded to the work account, whose server stamps its own."""
    add_home(composer, smtp_endpoint(smtp_server), send_mode=mode)
    ana = "ana@example.org"
    raw = mime("Dinner", sender=ana, to=f"{HOME}, bo@example.org", text="At 8?")
    ref = composer.seed(f"Delivered-To: {ME}\r\n{raw}")

    body = {"ref": ref, "mode": "reply_all"}
    started = composer.client.post(f"{MAIL}/drafts/prefill", json=body).json()

    came_from = (1, ME) if mode == "off" else (2, HOME)
    assert (started["account"], started["from"]) == came_from
    others = [each["address"] for each in (*started["to"], *started["cc"])]
    assert others == [ana, *([HOME] if mode == "off" else []), "bo@example.org"]


def test_a_reply_goes_from_its_own_account_when_that_was_sent_to_too(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    add_home(composer, smtp_endpoint(smtp_server))
    ref = composer.seed(mime("Dinner", to=f"{HOME}, {ALIAS}", text="At 8?"))
    body = {"ref": ref, "mode": "reply"}
    started = composer.client.post(f"{MAIL}/drafts/prefill", json=body).json()
    assert (started["account"], started["from"]) == (1, ALIAS)


def test_logs_hold_counts_and_codes_only(
    composer: Composer, caplog: pytest.LogCaptureFixture
) -> None:
    to = stranger()
    secret = "A-very-private-subject"
    with caplog.at_level(logging.INFO):
        ref = composer.save(to=[address(to)], subject=secret, text=secret)["ref"]
        composer.sent(ref)
    events = {record.message: record for record in caplog.records}
    finished = events["mail_send_finished"]
    assert finished.__dict__["state"] == "sent"
    assert finished.__dict__["recipient_count"] == 1
    assert finished.__dict__["rejected_count"] == 0
    assert finished.__dict__["filed"] is True
    assert "mail_draft_saved" in events
    assert "mail_send_requested" in events
    ours = [r for r in caplog.records if r.name.startswith("mailroom")]
    for record in ours:
        logged = json.dumps({key: str(value) for key, value in record.__dict__.items()})
        assert secret not in logged
        assert to not in logged
        # The access log has the path, as for every message route.
        assert ref not in logged or record.name == "mailroom.http"


def test_the_runner_limits_sends_and_leaves_no_claimed_send_behind() -> None:
    runner = SendRunner(threads=2, per_user=1, grace_seconds=0.05)
    release = threading.Event()
    ran: list[int] = []

    def job(number: int) -> Any:
        def run(_transfer: gate.Transfer) -> None:
            assert release.wait(5)
            ran.append(number)

        return run

    def boom(_transfer: gate.Transfer) -> None:
        raise RuntimeError

    first = runner.reserve(1)
    with pytest.raises(MailError) as busy:
        runner.reserve(1)
    assert busy.value.code == "busy"
    second = runner.reserve(2)
    with pytest.raises(MailError):
        runner.reserve(3)

    # Given back, the place is free again; twice is once, and a started slot stays taken.
    second.release()
    second.release()
    third = runner.reserve(3)
    third.start(boom)
    first.start(job(1))
    first.release()
    deadline = time.monotonic() + 5
    while runner.held[3] > 0:
        assert time.monotonic() < deadline
        time.sleep(0.01)
    assert runner.held[1] == 1

    # A send whose caller gave up on it still runs.
    late = runner.reserve(4)
    late.release()
    assert runner.held[4] == 0
    late.start(job(4))
    with pytest.raises(ValueError, match="started"):
        late.start(job(5))
    release.set()
    runner.close()
    deadline = time.monotonic() + 5
    while len(ran) < 2:
        assert time.monotonic() < deadline
        time.sleep(0.01)
    assert sorted(ran) == [1, 4]
    with pytest.raises(MailError):
        runner.reserve(5)


def test_closing_the_runner_cuts_what_is_still_running() -> None:
    runner = SendRunner(grace_seconds=0.01)
    cut = threading.Event()

    def stuck(transfer: gate.Transfer) -> None:
        deadline = time.monotonic() + 5
        while not transfer.aborted and time.monotonic() < deadline:
            time.sleep(0.01)
        if transfer.aborted:
            cut.set()

    runner.reserve(1).start(stuck)
    runner.close()
    assert cut.wait(5)


def invitation(organizer: str, *, subject: str = "Invitation", method: str = "REQUEST") -> str:
    """A mail to ``ALIAS`` that invites it to an event of ``organizer``."""
    return (
        f"From: Ana <{organizer}>\r\nTo: {ALIAS}\r\nSubject: {subject}\r\n"
        "Message-ID: <invitation@example.org>\r\nMIME-Version: 1.0\r\n"
        f"Content-Type: text/calendar; charset=utf-8; method={method}\r\n\r\n"
        f"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:{method}\r\nBEGIN:VEVENT\r\n"
        "UID:e1@example.org\r\nSEQUENCE:3\r\nSUMMARY:Planning\r\n"
        "DTSTART:20261214T100000Z\r\nDTEND:20261214T113000Z\r\n"
        f"ORGANIZER;CN=Ana:mailto:{organizer}\r\n"
        f"ATTENDEE;PARTSTAT=TENTATIVE:mailto:{ALIAS}\r\n"
        "END:VEVENT\r\nEND:VCALENDAR\r\n"
    )


def test_an_invitation_is_answered_to_its_organizer_by_the_identity_invited(
    composer: Composer, audited: Callable[[int], list[AuditRecord]], user: User
) -> None:
    organizer = stranger()
    ref = composer.seed(invitation(organizer))
    shown = composer.client.get(f"{MAIL}/messages/{ref}").json()["invite"]
    assert (shown["answers_as"], shown["answered"]) == (ALIAS, "tentative")

    url = f"{MAIL}/messages/{ref}/invite/answer"
    click = {"answer": "accepted", "answer_id": str(uuid.uuid4())}
    response = composer.client.post(url, json=click)
    assert response.status_code == 202, response.text
    composer.settled()
    assert composer.follow(response.json()["send_id"])["state"] == "sent"

    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    [delivered] = smtp.delivered_to(organizer)
    wire = parsed(delivered.raw)
    assert (wire["From"], wire["To"]) == (f"Alias <{ALIAS}>", f"Ana <{organizer}>")
    assert wire["Subject"] == "Accepted: Planning"
    assert wire["In-Reply-To"] == "<invitation@example.org>"
    assert wire.get_content_type() == "multipart/alternative"
    said, reply = wire.iter_parts()
    assert "Alias accepted this invitation." in cast("EmailMessage", said).get_content()
    assert reply.get_content_type() == "text/calendar"
    assert reply.get_param("method") == "REPLY"
    calendar = cast("EmailMessage", reply).get_content().replace("\r\n ", "")
    for line in ("METHOD:REPLY", "UID:e1@example.org", "SEQUENCE:3"):
        assert line in calendar.splitlines()
    assert f'ATTENDEE;PARTSTAT=ACCEPTED;CN="Alias":mailto:{ALIAS}' in calendar.splitlines()
    assert "\\Answered" in composer.contents("INBOX")[0].flags
    assert len(composer.contents("Sent")) == 1
    [record] = [r for r in audited(user.id) if r.detail.get("delivery") == "sent"]
    assert (record.actor, record.action, record.detail["to"]) == ("user", "send", [organizer])

    # The same click again is the send it made; a change of mind is another message.
    again = composer.client.post(url, json=click)
    assert again.json()["send_id"] == response.json()["send_id"]
    changed = composer.client.post(url, json={"answer": "declined", "answer_id": str(uuid.uuid4())})
    assert changed.status_code == 202, changed.text
    composer.settled()
    subjects = [parsed(m.raw)["Subject"] for m in smtp.delivered_to(organizer)]
    assert sorted(subjects) == ["Accepted: Planning", "Declined: Planning"]


def test_what_takes_no_answer_is_refused_and_sends_nothing(composer: Composer) -> None:
    organizer = stranger()
    cancelled = composer.seed(invitation(organizer, method="CANCEL"))
    own = composer.seed(invitation(ME))
    plain = composer.seed(mime("Hello", sender=f"Ana <{organizer}>", to=ME))
    click = {"answer": "accepted", "answer_id": str(uuid.uuid4())}
    for ref in (cancelled, own, plain):
        refused = composer.client.post(f"{MAIL}/messages/{ref}/invite/answer", json=click)
        assert detail(refused) == (400, "invalid_argument")
    for body in (
        click | {"answer": "maybe"},
        click | {"answer_id": "not an id"},
        {"answer": "accepted"},
        click | {"to": [organizer]},
    ):
        wrong = composer.client.post(f"{MAIL}/messages/{own}/invite/answer", json=body)
        assert wrong.status_code == 422, body
    composer.settled()
    assert composer.contents("Sent") == []
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    assert smtp.delivered_to(organizer) == []


def asking(to: str, *, subject: str = "Contract") -> str:
    """A mail to ``ALIAS`` that asks for a read receipt at ``to``."""
    return (
        f"From: Ana <{to}>\r\nTo: {ALIAS}\r\nSubject: {subject}\r\n"
        f"Message-ID: <{uuid.uuid4()}@example.org>\r\nDisposition-Notification-To: Ana <{to}>\r\n"
        "Content-Type: text/plain\r\n\r\nPlease read.\r\n"
    )


def receipt_asked(composer: Composer, ref: str) -> Any:
    return composer.client.get(f"{MAIL}/messages/{ref}").json()["receipt"]


def receipt_answer(composer: Composer, ref: str) -> tuple[str | None, bool]:
    """What the user answered, and whether it is known when."""
    asked = receipt_asked(composer, ref)
    return asked["answer"], asked["answered_at"] is not None


UNANSWERED = (None, False)


def test_a_read_receipt_goes_only_when_the_user_sends_it_and_once(
    composer: Composer, audited: Callable[[int], list[AuditRecord]], user: User
) -> None:
    sender = stranger()
    source = asking(sender)
    asking_id = parsed(source.encode())["Message-ID"]
    ref = composer.seed(source)
    smtp = SmtpTestServer.from_env()
    assert smtp is not None

    # Reading it, as often as one likes, sends nothing.
    asked = {"to": sender, "answers_as": ALIAS, "answer": None, "answered_at": None}
    assert receipt_asked(composer, ref) == asked
    assert receipt_asked(composer, ref) == asked
    composer.settled()
    assert smtp.delivered_to(sender) == []

    response = composer.client.post(f"{MAIL}/messages/{ref}/receipt")
    assert response.status_code == 202, response.text
    composer.settled()
    assert composer.follow(response.json()["send_id"])["state"] == "sent"
    [delivered] = smtp.delivered_to(sender)
    wire = parsed(delivered.raw)
    assert (wire["From"], wire["Subject"]) == (f"Alias <{ALIAS}>", "Read: Contract")
    assert wire.get_content_type() == "multipart/report"
    assert wire["Disposition-Notification-To"] is None
    assert f"Original-Message-ID: {asking_id}".encode() in delivered.raw
    assert "$MDNSent" in composer.contents("INBOX")[0].flags
    assert len(composer.contents("Sent")) == 1
    [record] = [r for r in audited(user.id) if r.detail.get("delivery") == "sent"]
    assert (record.actor, record.action, record.detail["to"]) == ("user", "send", [sender])

    # Answered: not asked again, and the button pressed again (a lost answer) is the same send.
    assert receipt_answer(composer, ref) == ("sent", True)
    again = composer.client.post(f"{MAIL}/messages/{ref}/receipt")
    assert again.json()["send_id"] == response.json()["send_id"]
    composer.settled()
    assert len(smtp.delivered_to(sender)) == 1


def test_a_declined_receipt_is_never_sent_nor_asked_again(
    composer: Composer,
    audited: Callable[[int], list[AuditRecord]],
    db_session: Session,
    user: User,
) -> None:
    sender = stranger()
    source = asking(sender)
    ref = composer.seed(source)
    assert composer.client.post(f"{MAIL}/messages/{ref}/receipt/decline").json() == {
        "answer": "declined"
    }
    assert "$MDNSent" in composer.contents("INBOX")[0].flags
    assert receipt_answer(composer, ref) == ("declined", True)
    [record] = [r for r in audited(user.id) if r.action == "receipt_decline"]
    assert (record.actor, record.result) == ("user", "ok")
    assert detail(composer.client.post(f"{MAIL}/messages/{ref}/receipt")) == (
        400,
        "invalid_argument",
    )

    # The app remembers it by itself too, as on a server that keeps no keywords.
    copy = composer.seed(source)
    assert receipt_answer(composer, copy) == ("declined", True)
    assert detail(composer.client.post(f"{MAIL}/messages/{copy}/receipt"))[0] == 400
    composer.settled()
    smtp = SmtpTestServer.from_env()
    assert smtp is not None
    assert smtp.delivered_to(sender) == []

    # Answered in another mail client.
    elsewhere = composer.seed(asking(sender), flags=("$MDNSent",))
    assert receipt_answer(composer, elsewhere) == ("unknown", False)
    assert detail(composer.client.post(f"{MAIL}/messages/{elsewhere}/receipt/decline"))[0] == 400

    assert composer.client.delete("/api/v1/accounts/1").status_code == 204
    assert db_session.scalars(select(ReceiptAnswered)).all() == []


@pytest.mark.usefixtures("audited")
def test_a_failed_receipt_may_be_sent_again(stubbed: Composer) -> None:
    sender = stranger()
    ref = stubbed.seed(asking(sender))
    with SmtpStub(refuse=[sender]) as stub:
        point_at(stubbed, stub)
        first = stubbed.client.post(f"{MAIL}/messages/{ref}/receipt").json()["send_id"]
        stubbed.settled()
        assert stubbed.follow(first)["state"] == "failed"
    assert receipt_answer(stubbed, ref) == UNANSWERED
    with SmtpStub() as stub:
        point_at(stubbed, stub)
        second = stubbed.client.post(f"{MAIL}/messages/{ref}/receipt").json()["send_id"]
        stubbed.settled()
        assert stubbed.follow(second)["state"] == "sent"
        # Not the empty sender a receipt should have: a relay may refuse it, and nobody is told.
        assert any(command.startswith(f"mail from:<{ALIAS}>") for command in stub.commands)
    assert receipt_answer(stubbed, ref) == ("sent", True)
    # It went: too late to decline.
    assert detail(stubbed.client.post(f"{MAIL}/messages/{ref}/receipt/decline"))[0] == 400


@pytest.mark.usefixtures("audited")
def test_a_receipt_that_may_have_gone_is_not_said_to_be_declined(stubbed: Composer) -> None:
    ref = stubbed.seed(asking(stranger()))
    with SmtpStub(end_reply=HANG_UP) as stub:
        point_at(stubbed, stub)
        first = stubbed.client.post(f"{MAIL}/messages/{ref}/receipt").json()["send_id"]
        stubbed.settled()
        assert stubbed.follow(first)["state"] == "unknown"
    assert receipt_answer(stubbed, ref) == UNANSWERED
    declined = stubbed.client.post(f"{MAIL}/messages/{ref}/receipt/decline")
    assert declined.json() == {"answer": "unknown"}
    assert receipt_answer(stubbed, ref) == ("unknown", True)


@pytest.mark.usefixtures("audited")
def test_a_receipt_declined_after_it_failed_is_not_sent(stubbed: Composer) -> None:
    sender = stranger()
    ref = stubbed.seed(asking(sender))
    with SmtpStub(refuse=[sender]) as stub:
        point_at(stubbed, stub)
        stubbed.client.post(f"{MAIL}/messages/{ref}/receipt")
        stubbed.settled()
    assert stubbed.client.post(f"{MAIL}/messages/{ref}/receipt/decline").json() == {
        "answer": "declined"
    }
    # Another tab still shows the question.
    with SmtpStub() as stub:
        point_at(stubbed, stub)
        assert detail(stubbed.client.post(f"{MAIL}/messages/{ref}/receipt"))[0] == 400
        assert stub.commands == []


def test_a_draft_asks_for_a_receipt_until_told_not_to(composer: Composer) -> None:
    compose_id = str(uuid.uuid4())

    def save(ref: str | None, **fields: Any) -> tuple[str, list[str]]:
        saved = composer.save(
            compose_id=compose_id,
            ref=ref,
            to=[address("ada@example.org")],
            **{"from": ALIAS},
            **fields,
        )
        [stored] = composer.contents("Drafts")
        asked = parsed(stored.source).get_all("Disposition-Notification-To") or []
        assert composer.read(saved["ref"])["asks_receipt"] is bool(asked)
        return saved["ref"], [str(value) for value in asked]

    ref, asked = save(None)
    assert asked == []
    ref, asked = save(ref, asks_receipt=True)
    assert asked == [ALIAS]
    # A client that does not know of it, an agent's edit among them, leaves it as it was.
    ref, asked = save(ref, text="Edited")
    assert asked == [ALIAS]
    _, asked = save(ref, asks_receipt=False)
    assert asked == []


def test_an_agents_edit_changes_what_a_draft_asks_only_when_told_to(
    composer: Composer, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(composer.application.state, "tool_groups", GROUPS)
    _row, raw = create_token(
        db_session,
        user.id,
        name="Script",
        tool_groups=["mail_read", "mail_draft"],
        reach=WHOLE,
        expires_in=None,
    )
    web = composer.client
    script = TestClient(
        composer.application,
        base_url="https://testserver",
        headers={"Authorization": f"Bearer {raw}"},
    )
    compose_id = str(uuid.uuid4())
    for asked in (False, True):
        composer.client = web
        ref = composer.save(compose_id=compose_id, asks_receipt=asked)["ref"]
        composer.client = script
        ref = composer.save(compose_id=compose_id, ref=ref)["ref"]
        assert composer.read(ref)["asks_receipt"] is asked
        ref = composer.save(compose_id=compose_id, ref=ref, asks_receipt=not asked)["ref"]
        assert composer.read(ref)["asks_receipt"] is not asked
        compose_id = str(uuid.uuid4())


def test_a_token_sends_a_receipt_only_as_far_as_its_ceiling_lets_it(
    composer: Composer,
    db_session: Session,
    user: User,
    smtp_server: SmtpTestServer,
    audited: Callable[[int], list[AuditRecord]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(composer.application.state, "tool_groups", GROUPS)
    sender = stranger()
    ref = composer.seed(asking(sender))
    web = composer.client

    def script(reach: Reach) -> TestClient:
        _row, raw = create_token(
            db_session,
            user.id,
            name="Script",
            tool_groups=["mail_read", "mail_receipts"],
            reach=reach,
            expires_in=None,
        )
        return TestClient(
            composer.application,
            base_url="https://testserver",
            headers={"Authorization": f"Bearer {raw}"},
        )

    refused = script(Reach(None, "drafts")).post(f"{MAIL}/messages/{ref}/receipt")
    assert detail(refused)[0] == 400
    assert smtp_server.delivered_to(sender) == []
    composer.client = script(WHOLE)
    sent = composer.client.post(f"{MAIL}/messages/{ref}/receipt")
    assert sent.status_code == 202, sent.text
    composer.settled()
    assert composer.follow(sent.json()["send_id"])["state"] == "sent"
    composer.client = web
    assert receipt_answer(composer, ref) == ("sent", True)
    assert len(smtp_server.delivered_to(sender)) == 1
    records = [r for r in audited(user.id) if r.action == "send"]
    assert {(r.actor, r.detail["delivery"]) for r in records} == {
        ("agent", "refused"),
        ("agent", "sent"),
    }
    assert all(r.token_id is not None for r in records)


def test_a_message_sent_asks_for_the_receipt_its_draft_did(
    composer: Composer, smtp_server: SmtpTestServer
) -> None:
    to = stranger()
    saved = composer.save(to=[address(to)], subject="Contract", asks_receipt=True)
    assert composer.sent(saved["ref"])["state"] == "sent"
    [delivered] = smtp_server.delivered_to(to)
    assert parsed(delivered.raw)["Disposition-Notification-To"] == ME


def test_a_message_that_asks_for_no_receipt_gets_none(composer: Composer) -> None:
    sender = stranger()
    plain = composer.seed(mime("Hello", sender=f"Ana <{sender}>", to=ME))
    own = composer.seed(asking(ME))
    for ref in (plain, own):
        assert receipt_asked(composer, ref) is None
        for path in ("receipt", "receipt/decline"):
            refused = composer.client.post(f"{MAIL}/messages/{ref}/{path}")
            assert detail(refused) == (400, "invalid_argument")
    composer.settled()
    assert composer.contents("Sent") == []
