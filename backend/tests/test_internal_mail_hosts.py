"""``MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS``: how it is read, and an account at an address it does
not list."""

from __future__ import annotations

import ipaddress
import socket
from typing import TYPE_CHECKING

import pytest

from mailroom.accounts.store import user_store
from mailroom.config.internal_mail_hosts import INTERNAL_MAIL_HOSTS_ENV, internal_mail_hosts
from mailroom.mail.service.send import smtp_sender
from mailroom.worker.context import Mailboxes
from mailroom_core.mail import Envelope, MailError
from tests.test_api_accounts import added, new_account

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.engine import Engine
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom_core.crypto import SecretsSubkey


def test_unset_allows_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(INTERNAL_MAIL_HOSTS_ENV)
    found = internal_mail_hosts()
    assert (found.names, found.networks) == (frozenset(), ())
    assert not found.allows("localhost", ipaddress.ip_address("127.0.0.1"))


def test_names_addresses_and_networks(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv(
        INTERNAL_MAIL_HOSTS_ENV,
        "Mail.LAN, dovecot  mail_server.,10.0.0.5 192.168.1.0/24,fd00::/8, 10.0.0.5/8 *.lan 1.2.3",
    )
    found = internal_mail_hosts()
    assert found.names == {"mail.lan", "dovecot", "mail_server"}
    assert [str(network) for network in found.networks] == [
        "10.0.0.5/32",
        "192.168.1.0/24",
        "fd00::/8",
    ]
    assert found.setting == INTERNAL_MAIL_HOSTS_ENV
    # Host bits set, a wildcard, a short address: each said, none guessed at.
    left_out = [record.getMessage() for record in caplog.records]
    assert [
        entry in text
        for entry, text in zip(["10.0.0.5/8", "*.lan", "1.2.3"], left_out, strict=True)
    ] == [True] * 3


def test_an_internal_account_is_refused_in_the_api_and_the_worker(
    user_client: TestClient,
    user: User,
    application: FastAPI,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv(INTERNAL_MAIL_HOSTS_ENV)
    none = internal_mail_hosts()
    monkeypatch.setattr(application.state, "internal_mail_hosts", none)
    with socket.create_server(("127.0.0.1", 0)) as listener:
        listener.settimeout(0)
        endpoint = {"host": "127.0.0.1", "port": listener.getsockname()[1], "tls": "implicit"}
        account_id = added(user_client, new_account(imap=endpoint, smtp=endpoint))

        answer = user_client.post(f"/api/v1/accounts/{account_id}/test").json()
        assert (answer["ok"], answer["code"]) == (False, "internal_host")
        assert INTERNAL_MAIL_HOSTS_ENV in answer["message"]
        assert "127.0.0.1" not in answer["message"]

        mailboxes = Mailboxes(
            migrated_engine, secrets_subkey, application.state.mail_ssl_context, none
        )
        try:
            with (
                mailboxes.lease(user.id, 1) as connections,
                pytest.raises(MailError) as refused,
            ):
                connections.folders(account_id)
        finally:
            mailboxes.close()
        assert refused.value.code == "internal_host"

        sender = smtp_sender(
            user_store(migrated_engine, user.id),
            secrets_subkey,
            application.state.mail_ssl_context,
            none,
        )
        with pytest.raises(MailError) as unsent:
            sender.send(account_id, Envelope("a@example.org", ("b@example.org",)), b"\r\n")
        assert unsent.value.code == "internal_host"
        with pytest.raises(BlockingIOError):
            listener.accept()
