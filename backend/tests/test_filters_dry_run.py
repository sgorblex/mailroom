"""Dry runs against the Dovecot ``IMAP_TEST_HOST`` names (``mise run test-backend-mail`` starts
one); skipped without it."""

from __future__ import annotations

import threading
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from email.utils import format_datetime
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

import pytest
from imapclient import IMAPClient

from mailroom.filters import runs
from mailroom_core.filters import Folder, get_match_timeout, load_filter, set_match_timeout
from mailroom_core.mail import MESSAGES
from tests.support.mail import mail_servers_ssl_context
from tests.test_api_accounts import added, new_account
from tests.test_api_filters import SHOP_SPEC, add_filter, rule_set

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom_core.testing import ImapTestServer

SHOP = "Shop <news@shop.example>"
BANK = "Bank <alerts@bank.example>"


def message(sender: str, subject: str) -> bytes:
    mail = EmailMessage()
    mail["From"] = sender
    mail["To"] = "me@example.org"
    mail["Subject"] = subject
    mail.set_content("Hello.\n")
    return mail.as_bytes()


class Mailbox:
    def __init__(self, server: ImapTestServer, login: str) -> None:
        self.server = server
        self.login = login

    def client(self) -> IMAPClient:
        conn = IMAPClient(
            self.server.host, self.server.port, ssl=True, ssl_context=mail_servers_ssl_context()
        )
        conn.login(self.login, self.server.password)
        return conn

    def append(self, folder: str, *messages: tuple[str, str, bool]) -> None:
        conn = self.client()
        try:
            if not conn.folder_exists(folder):
                conn.create_folder(folder)
            for sender, subject, starred in messages:
                conn.append(
                    folder, message(sender, subject), flags=[b"\\Flagged"] if starred else []
                )
        finally:
            conn.logout()

    def append_raw(self, folder: str, raw: bytes) -> None:
        conn = self.client()
        try:
            conn.append(folder, raw)
        finally:
            conn.logout()

    def seen(self, folder: str) -> list[bool]:
        conn = self.client()
        try:
            conn.select_folder(folder, readonly=True)
            fetched = conn.fetch(conn.search("ALL"), ["FLAGS"])
            return [b"\\Seen" in data[b"FLAGS"] for data in fetched.values()]
        finally:
            conn.logout()

    def subjects(self, folder: str) -> list[str]:
        conn = self.client()
        try:
            conn.select_folder(folder, readonly=True)
            fetched = conn.fetch(conn.search("ALL"), ["ENVELOPE"])
            return [data[b"ENVELOPE"].subject.decode() for data in fetched.values()]
        finally:
            conn.logout()


@pytest.fixture
def mailbox(
    imap_server: ImapTestServer, application: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> Mailbox:
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    return Mailbox(imap_server, imap_server.unique_user("filters"))


@pytest.fixture
def account(user_client: TestClient, mailbox: Mailbox) -> int:
    server = mailbox.server
    endpoint = {"host": server.host, "port": server.port, "tls": "implicit"}
    account = new_account(login=mailbox.login, password=server.password, imap=endpoint)
    return added(user_client, account)


def dry_run_of(client: TestClient, rule_set_id: int) -> dict[str, Any]:
    response = client.post(f"/api/v1/rule-sets/{rule_set_id}/dry-run")
    assert response.status_code == 200, response.json()
    run: dict[str, Any] = response.json()
    return run


def test_a_dry_run_reports_matches_and_changes_nothing(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    mailbox.append(
        "INBOX", (SHOP, "Autumn sale", False), (BANK, "Statement", False), (SHOP, "Picks", True)
    )
    mailbox.append("Archive", (BANK, "Old", False))
    created = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set())
    rule_set_id = created.json()["id"]
    shop = add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)
    bank_spec = {
        "criterion": {"type": "subject_matches", "args": {"pattern": "^Statement"}},
        "action": {"type": "delete"},
    }
    bank = add_filter(user_client, rule_set_id, "Bank", bank_spec)
    off = add_filter(user_client, rule_set_id, "Off", SHOP_SPEC)
    user_client.patch(f"/api/v1/filters/{off}", json={"enabled": False})

    run = dry_run_of(user_client, rule_set_id)
    assert (run["dry_run"], run["trigger"], run["error"]) == (True, "manual", None)
    assert run["created_at"] == run["started_at"]
    assert run["finished_at"] is not None
    result = run["result"]
    assert (result["folder"], result["dry_run"], result["limited_to_newest"]) == (
        ["INBOX"],
        True,
        None,
    )
    assert [entry["filter_id"] for entry in result["filters"]] == [shop, bank]
    assert result["filters"][0]["spec"] == load_filter(SHOP_SPEC).to_spec()
    assert [m["subject"] for m in result["filters"][0]["matched"]] == ["Autumn sale", "Picks"]
    assert result["filters"][0]["matched"][0]["from"] == "Shop <news@shop.example>"
    assert [m["subject"] for m in result["filters"][1]["matched"]] == ["Statement"]
    assert not any(entry["executed"] for entry in result["filters"])

    assert mailbox.subjects("INBOX") == ["Autumn sale", "Statement", "Picks"]
    assert mailbox.subjects("Archive") == ["Old"]
    assert mailbox.seen("INBOX") == [False, False, False]
    runs = user_client.get(f"/api/v1/rule-sets/{rule_set_id}/runs").json()
    assert [r["id"] for r in runs] == [run["id"]]


def test_a_nul_in_a_header_does_not_stop_the_report(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    """A third party's encoded word may decode to a NUL, which ``jsonb`` refuses."""
    mailbox.append("INBOX", (SHOP, "Plain", False))
    raw = (
        b"From: Shop <news@shop.example>\r\nTo: me@example.org\r\n"
        b"Subject: =?utf-8?q?Sale=00now?=\r\n\r\nHello.\r\n"
    )
    mailbox.append_raw("INBOX", raw)
    created = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set())
    rule_set_id = created.json()["id"]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)

    run = dry_run_of(user_client, rule_set_id)
    [entry] = run["result"]["filters"]
    assert [m["subject"] for m in entry["matched"]] == ["Plain", "Salenow"]


def test_a_star_marker_looks_at_starred_mail(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    mailbox.append("INBOX", (SHOP, "Autumn sale", False), (SHOP, "Picks", True))
    body = rule_set(marker="starred")
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)

    result = dry_run_of(user_client, rule_set_id)["result"]
    assert [m["subject"] for m in result["filters"][0]["matched"]] == ["Picks"]
    assert result["filters"][0]["spec"] == load_filter(SHOP_SPEC).to_spec()


def test_a_nested_folder_is_found_with_the_servers_delimiter(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    conn = mailbox.client()
    try:
        delimiter = conn.list_folders("", "")[0][1].decode()
    finally:
        conn.logout()
    mailbox.append(f"Archive{delimiter}2026", (SHOP, "Kept", False))
    body = rule_set(folder=["Archive", "2026"])
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)

    result = dry_run_of(user_client, rule_set_id)["result"]
    assert result["folder"] == ["Archive", "2026"]
    assert [m["subject"] for m in result["filters"][0]["matched"]] == ["Kept"]


def test_a_missing_folder_is_mailbox_missing(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    _ = mailbox
    body = rule_set(folder=["Nowhere"])
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)
    response = user_client.post(f"/api/v1/rule-sets/{rule_set_id}/dry-run")
    assert response.status_code == 404
    assert response.json()["detail"] == {
        "code": "mailbox_missing",
        "message": MESSAGES["mailbox_missing"],
    }


@pytest.fixture
def quick_match_timeout() -> Any:
    before = get_match_timeout()
    set_match_timeout(0.05)
    yield
    set_match_timeout(before)


@pytest.mark.usefixtures("quick_match_timeout")
def test_a_pattern_out_of_time_fails_the_dry_run(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    """The filter engine times the match out; the run records the kind, not the pattern."""
    mailbox.append("INBOX", (SHOP, "a" * 40 + "!", False))
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set()).json()[
        "id"
    ]
    spec = {
        "criterion": {"type": "subject_matches", "args": {"pattern": "(a|aa)+$"}},
        "action": {"type": "delete"},
    }
    add_filter(user_client, rule_set_id, "Backtracks", spec)
    response = user_client.post(f"/api/v1/rule-sets/{rule_set_id}/dry-run")
    assert (response.status_code, response.json()["detail"]["code"]) == (400, "match_timeout")
    [run] = user_client.get(f"/api/v1/rule-sets/{rule_set_id}/runs").json()
    assert run["error"].startswith("match_timeout: ")
    assert "(a|aa)" not in run["error"]


def test_a_dry_run_looks_at_the_newest_messages_only(
    user_client: TestClient, mailbox: Mailbox, account: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    mailbox.append("INBOX", *[(SHOP, f"Sale {n}", False) for n in range(5)])
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set()).json()[
        "id"
    ]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)

    monkeypatch.setattr(runs, "DRY_RUN_MAX_MESSAGES", 3)
    result = dry_run_of(user_client, rule_set_id)["result"]
    assert result["limited_to_newest"] == 3
    assert [m["subject"] for m in result["filters"][0]["matched"]] == ["Sale 2", "Sale 3", "Sale 4"]

    monkeypatch.setattr(runs, "DRY_RUN_MAX_MESSAGES", 5)
    result = dry_run_of(user_client, rule_set_id)["result"]
    assert result["limited_to_newest"] is None
    assert len(result["filters"][0]["matched"]) == 5


def test_a_dry_run_out_of_time_is_stopped(
    user_client: TestClient, mailbox: Mailbox, account: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The pool's deadline: the call is abandoned, whatever its work still does."""
    mailbox.append("INBOX", (SHOP, "Sale", False))
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set()).json()[
        "id"
    ]
    add_filter(user_client, rule_set_id, "Shop", SHOP_SPEC)
    # The run given up on goes on once the request has ended: its session on the pool's thread would
    # else seem a second connection of the request.
    answered, begun, ended = threading.Event(), threading.Event(), threading.Event()
    real_run = Folder.run

    def slow_run(*args: Any, **kwargs: Any) -> Any:
        begun.set()
        try:
            answered.wait(30)
            return real_run(*args, **kwargs)
        finally:
            ended.set()

    monkeypatch.setattr(Folder, "run", slow_run)
    monkeypatch.setattr(runs, "DRY_RUN_SECONDS", 0)
    try:
        response = user_client.post(f"/api/v1/rule-sets/{rule_set_id}/dry-run")
    finally:
        answered.set()
    assert (response.status_code, response.json()["detail"]["code"]) == (504, "dry_run_timeout")
    # Never begun where the pool could still cancel it.
    assert not begun.is_set() or ended.wait(30)


def test_older_than_days_counts_from_the_users_today(
    user_client: TestClient,
    mailbox: Mailbox,
    account: int,
    application: FastAPI,
    sessions: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Kiritimati (UTC+14) is always a day or two ahead of Pago Pago (UTC-11)."""
    monkeypatch.setattr(application.state, "session_maker", sessions)
    behind = datetime.now(ZoneInfo("Pacific/Pago_Pago")).replace(hour=12, minute=0)
    mail = EmailMessage()
    mail["From"] = SHOP
    mail["Subject"] = "Sale"
    mail["Date"] = format_datetime(behind)
    mail.set_content("Hello.\n")
    mailbox.append_raw("INBOX", mail.as_bytes())
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set()).json()[
        "id"
    ]
    spec = {
        "criterion": {"type": "older_than_days", "args": {"days": 0}},
        "action": {"type": "mark_as_read"},
    }
    add_filter(user_client, rule_set_id, "Before today", spec)

    def matched(zone: str) -> int:
        body = {"time_zone": zone}
        assert user_client.put("/api/v1/auth/me/time-zone", json=body).status_code == 200
        return len(dry_run_of(user_client, rule_set_id)["result"]["filters"][0]["matched"])

    assert matched("Pacific/Kiritimati") == 1
    # The home zone's today, as the runs', whichever the browser is in.
    device = {"time_zone": "Pacific/Kiritimati"}
    path = "/api/v1/auth/me/device-time-zone"
    assert user_client.put(path, json=device).status_code == 200
    assert matched("Pacific/Pago_Pago") == 0


def test_older_than_age_checks_the_minutes_on_the_server_s_mail(
    user_client: TestClient, mailbox: Mailbox, account: int
) -> None:
    """The server's search narrows by day; the age to the minute is read from each Date."""
    now = datetime.now(UTC)
    for minutes, subject in ((30, "Half an hour"), (5, "Five minutes")):
        mail = EmailMessage()
        mail["From"] = SHOP
        mail["Subject"] = subject
        # Its own zone far ahead: the day it names is UTC's next one.
        mail["Date"] = format_datetime(
            (now - timedelta(minutes=minutes)).astimezone(ZoneInfo("Pacific/Kiritimati"))
        )
        mail.set_content("Hello.\n")
        mailbox.append_raw("INBOX", mail.as_bytes())
    rule_set_id = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set()).json()[
        "id"
    ]
    spec = {
        "criterion": {"type": "older_than_age", "args": {"amount": 10, "unit": "minutes"}},
        "action": {"type": "mark_as_read"},
    }
    add_filter(user_client, rule_set_id, "Ten minutes", spec)
    assert len(dry_run_of(user_client, rule_set_id)["result"]["filters"][0]["matched"]) == 1
