"""Accounts signed in through their provider (``mailroom.accounts.provider_sign_in``): the flow
from ``/accounts/oauth/start`` to the callback, the access tokens a login gets, and a refused
sign-in, against a provider answered by ``httpx.MockTransport``."""

from __future__ import annotations

import base64
import json
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import pytest

from mailroom.accounts import provider_sign_in
from mailroom.accounts.autoconfig import SuggestedEndpoint, Suggestion, with_sign_in
from mailroom.accounts.provider_sign_in import SPECS, ProviderClient, ProviderTokens
from mailroom.accounts.store import account_password, load_accounts, user_store
from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.auth.users import create_user
from mailroom.mail.connections import PasswordMissing, login_secret

if TYPE_CHECKING:
    from collections.abc import Iterator

    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom_core.crypto import SecretsSubkey

ADDRESS = "ale@gmail.com"
REDIRECT = "https://mailroom.example.org/api/v1/accounts/oauth/callback"


def id_token(**claims: object) -> str:
    def part(value: object) -> str:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()

    return f"{part({'alg': 'RS256'})}.{part(claims)}.c2ln"


class Provider:
    """A token endpoint: codes and refresh tokens it takes, and every request it saw."""

    def __init__(self) -> None:
        self.address = ADDRESS
        self.revoked: set[str] = set()
        self.rotate = False
        self.requests: list[dict[str, str]] = []
        self.refreshes = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        form = {key: values[0] for key, values in parse_qs(request.content.decode()).items()}
        self.requests.append({"url": str(request.url), **form})
        if request.url.path.endswith("/revoke"):
            self.revoked.add(form["token"])
            return httpx.Response(200)
        if form.get("grant_type") == "authorization_code":
            return httpx.Response(
                200,
                json={
                    "access_token": "at-1",
                    "refresh_token": "rt-1",
                    "expires_in": 3600,
                    "id_token": id_token(email=self.address, email_verified=True),
                },
            )
        token = form.get("refresh_token", "")
        if token in self.revoked:
            return httpx.Response(400, json={"error": "invalid_grant"})
        self.refreshes += 1
        answer: dict[str, Any] = {"access_token": f"at-r{self.refreshes}", "expires_in": 3600}
        if self.rotate:
            answer["refresh_token"] = f"{token}-next"
        return httpx.Response(200, json=answer)


@pytest.fixture
def provider() -> Iterator[Provider]:
    answering = Provider()
    tokens = ProviderTokens(
        {
            name: ProviderClient(SPECS[name], f"{name}-client", f"{name}-secret")
            for name in ("google", "microsoft")
        },
        REDIRECT,
        transport=httpx.MockTransport(answering),
    )
    provider_sign_in.set_provider_tokens(tokens)
    yield answering
    provider_sign_in.set_provider_tokens(None)


def started(client: TestClient, **body: Any) -> dict[str, list[str]]:
    response = client.post("/api/v1/accounts/oauth/start", json=body)
    assert response.status_code == 200, response.text
    url = urlsplit(response.json()["url"])
    return parse_qs(url.query)


def draft(**changes: Any) -> dict[str, Any]:
    return {"login": ADDRESS, "send_mode": "drafts", "name": "Gmail"} | changes


def called_back(client: TestClient, state: str, **query: str) -> httpx.Response:
    """The provider's callback, then the finish its page goes on to (with the session)."""
    params = {"state": state, **query}
    page = client.get("/api/v1/accounts/oauth/callback", params=params, follow_redirects=False)
    assert page.status_code == 200
    assert f'url=/api/v1/accounts/oauth/finish?{urlencode(params).replace("&", "&amp;")}"' in (
        page.text
    )
    return client.get("/api/v1/accounts/oauth/finish", params=params, follow_redirects=False)


def signed_in(client: TestClient, provider_name: str = "google") -> int:
    query = started(client, provider=provider_name, account=draft())
    response = called_back(client, query["state"][0], code="the-code")
    assert response.status_code == 303
    target = urlsplit(response.headers["location"])
    assert parse_qs(target.query) == {"signed_in": [provider_name]}
    return int(target.path.rsplit("/", 1)[1])


def test_only_the_providers_with_a_client_are_offered(
    user_client: TestClient, provider: Provider
) -> None:
    assert user_client.get("/api/v1/accounts/oauth/providers").json() == ["google", "microsoft"]
    provider_sign_in.set_provider_tokens(ProviderTokens({}, REDIRECT))
    assert user_client.get("/api/v1/accounts/oauth/providers").json() == []
    response = user_client.post(
        "/api/v1/accounts/oauth/start", json={"provider": "google", "account": draft()}
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "sign_in_unavailable"


def test_a_new_account_signs_in_through_google(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    query = started(user_client, provider="google", account=draft())
    assert query["client_id"] == ["google-client"]
    assert query["redirect_uri"] == [REDIRECT]
    assert query["login_hint"] == [ADDRESS]
    assert query["code_challenge_method"] == ["S256"]
    assert query["access_type"] == ["offline"]
    assert "https://mail.google.com/" in query["scope"][0].split()

    response = called_back(user_client, query["state"][0], code="the-code")
    account_id = int(urlsplit(response.headers["location"]).path.rsplit("/", 1)[1])
    exchange = provider.requests[-1]
    assert exchange["grant_type"] == "authorization_code"
    assert exchange["code"] == "the-code"
    assert exchange["redirect_uri"] == REDIRECT
    assert exchange["code_verifier"]

    [listed] = user_client.get("/api/v1/accounts").json()
    assert listed["id"] == account_id
    assert listed["sign_in"] == "google"
    assert listed["has_password"] is True
    assert listed["login"] == ADDRESS
    assert listed["name"] == "Gmail"
    assert listed["imap"] == {"host": "imap.gmail.com", "port": 993, "tls": "implicit"}
    assert listed["identities"] == [{"address": ADDRESS, "name": None, "default": True}]
    assert listed["authserv_id"] == "mx.google.com"
    store = user_store(migrated_engine, user.id)
    assert account_password(store, secrets_subkey, account_id) == "rt-1"

    # Replayed, the same state is refused.
    again = called_back(user_client, query["state"][0], code="the-code")
    assert parse_qs(urlsplit(again.headers["location"]).query) == {
        "sign_in_error": ["state_invalid"]
    }


def test_another_address_is_refused(user_client: TestClient, provider: Provider) -> None:
    provider.address = "someone-else@gmail.com"
    query = started(user_client, provider="google", account=draft())
    response = called_back(user_client, query["state"][0], code="the-code")
    assert response.headers["location"] == "/settings/accounts?sign_in_error=other_address"
    assert user_client.get("/api/v1/accounts").json() == []


def test_a_denied_consent_adds_nothing(user_client: TestClient, provider: Provider) -> None:
    query = started(user_client, provider="google", account=draft())
    response = called_back(user_client, query["state"][0], error="access_denied")
    assert response.headers["location"] == "/settings/accounts?sign_in_error=denied"
    assert provider.requests == []


def test_another_users_flow_is_refused(
    user_client: TestClient, provider: Provider, db_session: Session
) -> None:
    query = started(user_client, provider="google", account=draft())
    other = create_user(db_session, "mallory", "a long enough password 1")
    user_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, other))
    response = called_back(user_client, query["state"][0], code="the-code")
    assert response.headers["location"] == "/settings/accounts?sign_in_error=state_invalid"
    assert user_client.get("/api/v1/accounts").json() == []


def test_a_login_gets_an_access_token_held_until_it_nears_expiry(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    account_id = signed_in(user_client)
    store = user_store(migrated_engine, user.id)
    assert login_secret(store, secrets_subkey, account_id) == "at-r1"
    assert login_secret(store, secrets_subkey, account_id) == "at-r1"
    assert provider.refreshes == 1
    assert provider.requests[-1]["refresh_token"] == "rt-1"


def test_a_refused_refresh_drops_the_sign_in(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    account_id = signed_in(user_client)
    provider.revoked.add("rt-1")
    store = user_store(migrated_engine, user.id)
    with pytest.raises(PasswordMissing):
        login_secret(store, secrets_subkey, account_id)
    [listed] = user_client.get("/api/v1/accounts").json()
    assert listed["has_password"] is False
    assert listed["sign_in"] == "google"

    # Signing in again stores a new sign-in (the provider gives "rt-1" again, valid anew).
    provider.revoked.clear()
    query = started(user_client, provider="google", account_id=account_id)
    assert "account" not in query
    response = called_back(user_client, query["state"][0], code="again")
    assert response.headers["location"] == f"/settings/accounts/{account_id}?signed_in=google"
    [listed] = user_client.get("/api/v1/accounts").json()
    assert listed["has_password"] is True
    assert login_secret(store, secrets_subkey, account_id) == "at-r1"


def test_an_unreachable_provider_is_no_lost_sign_in(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    from mailroom_core.mail import MailError

    account_id = signed_in(user_client)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    tokens = ProviderTokens(
        {"google": ProviderClient(SPECS["google"], "c", "s")},
        REDIRECT,
        transport=httpx.MockTransport(down),
    )
    provider_sign_in.set_provider_tokens(tokens)
    store = user_store(migrated_engine, user.id)
    with pytest.raises(MailError) as raised:
        login_secret(store, secrets_subkey, account_id)
    assert raised.value.code == "unreachable"
    assert account_password(store, secrets_subkey, account_id) == "rt-1"


def test_a_rotated_refresh_token_is_kept(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    provider.address = "ale@outlook.com"
    provider.rotate = True
    query = started(
        user_client, provider="microsoft", account=draft(login="ale@outlook.com", name="Outlook")
    )
    assert query["prompt"] == ["select_account"]
    response = called_back(user_client, query["state"][0], code="the-code")
    account_id = int(urlsplit(response.headers["location"]).path.rsplit("/", 1)[1])
    store = user_store(migrated_engine, user.id)
    assert load_accounts(store).account(account_id).smtp.tls == "starttls"
    assert login_secret(store, secrets_subkey, account_id) == "at-r1"
    assert account_password(store, secrets_subkey, account_id) == "rt-1-next"


def test_editing_keeps_the_sign_in_and_a_password_replaces_it(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
) -> None:
    account_id = signed_in(user_client)
    [listed] = user_client.get("/api/v1/accounts").json()
    fields = {
        key: listed[key]
        for key in ("login", "send_mode", "imap", "smtp", "identities", "authserv_id")
    }
    response = user_client.put(f"/api/v1/accounts/{account_id}", json=fields | {"name": "Mine"})
    assert response.status_code == 200, response.text
    assert response.json()["sign_in"] == "google"
    store = user_store(migrated_engine, user.id)
    assert load_accounts(store).account(account_id).auth.type == "xoauth2"

    response = user_client.put(
        f"/api/v1/accounts/{account_id}", json=fields | {"password": "an app password"}
    )
    assert response.status_code == 200
    assert "sign_in" not in response.json()
    assert load_accounts(store).account(account_id).auth.type == "password"
    assert provider.revoked == set()


def test_a_signed_in_account_keeps_the_providers_servers(
    user_client: TestClient, provider: Provider, user: User, migrated_engine: Engine
) -> None:
    account_id = signed_in(user_client)
    [listed] = user_client.get("/api/v1/accounts").json()
    elsewhere = {"host": "mail.example.org", "port": 993, "tls": "implicit"}
    fields = {key: listed[key] for key in ("login", "send_mode", "identities")}
    response = user_client.put(
        f"/api/v1/accounts/{account_id}", json=fields | {"imap": elsewhere, "smtp": elsewhere}
    )
    assert response.status_code == 200, response.text
    account = load_accounts(user_store(migrated_engine, user.id)).account(account_id)
    assert (account.imap.host, account.smtp.host) == ("imap.gmail.com", "smtp.gmail.com")


def test_signing_a_password_account_in_moves_it_to_the_providers_servers(
    user_client: TestClient, provider: Provider, user: User, migrated_engine: Engine
) -> None:
    elsewhere = {"host": "mail.example.org", "port": 993, "tls": "implicit"}
    response = user_client.post(
        "/api/v1/accounts",
        json=draft(password="an app password", imap=elsewhere, smtp=elsewhere)
        | {"identities": [{"address": ADDRESS}]},
    )
    assert response.status_code == 201, response.text
    account_id = response.json()["id"]
    query = started(user_client, provider="google", account_id=account_id)
    response = called_back(user_client, query["state"][0], code="the-code")
    assert response.headers["location"] == f"/settings/accounts/{account_id}?signed_in=google"
    account = load_accounts(user_store(migrated_engine, user.id)).account(account_id)
    assert account.auth.type == "xoauth2"
    assert (account.imap.host, account.smtp.host) == ("imap.gmail.com", "smtp.gmail.com")


def test_a_used_state_is_refused(user_client: TestClient, provider: Provider) -> None:
    query = started(user_client, provider="google", account=draft())
    assert called_back(user_client, query["state"][0], code="the-code").status_code == 303
    response = called_back(user_client, query["state"][0], code="the-code")
    assert response.headers["location"] == "/settings/accounts?sign_in_error=state_invalid"


def test_a_send_after_a_refused_refresh_failed(
    user_client: TestClient,
    provider: Provider,
    user: User,
    migrated_engine: Engine,
    secrets_subkey: SecretsSubkey,
) -> None:
    import ssl

    from mailroom.config.internal_mail_hosts import internal_mail_hosts
    from mailroom.mail.service.send import smtp_sender
    from mailroom_core.mail import Envelope, MailError

    account_id = signed_in(user_client)
    provider.revoked.add("rt-1")
    sender = smtp_sender(
        user_store(migrated_engine, user.id),
        secrets_subkey,
        ssl.create_default_context(),
        internal_mail_hosts(),
    )
    with pytest.raises(MailError) as raised:
        sender.send(account_id, Envelope(ADDRESS, (ADDRESS,)), b"Subject: hi\r\n\r\nhi\r\n")
    assert raised.value.code == "auth_failed"


def test_removing_the_account_leaves_the_sign_in_at_the_provider(
    user_client: TestClient, provider: Provider
) -> None:
    account_id = signed_in(user_client)
    assert user_client.delete(f"/api/v1/accounts/{account_id}").status_code == 204
    assert provider.revoked == set()


def test_autoconfig_offers_the_sign_in_only_with_a_client() -> None:
    def suggestion(provider: str, *, supported: bool) -> Suggestion:
        endpoint = SuggestedEndpoint(host="h", port=993, tls="implicit")
        return Suggestion(
            source="preset",
            origin=None,
            provider=provider,
            supported=supported,
            note=None,
            login="address",
            imap=endpoint,
            smtp=endpoint,
        )

    gmail = with_sign_in(suggestion("Gmail", supported=True), {"google"})
    assert gmail.sign_in == "google"
    outlook = with_sign_in(suggestion("Microsoft", supported=False), {"google"})
    assert (outlook.sign_in, outlook.supported) == (None, False)
    outlook = with_sign_in(suggestion("Microsoft", supported=False), {"microsoft"})
    assert (outlook.sign_in, outlook.supported) == ("microsoft", True)
    assert with_sign_in(suggestion("iCloud", supported=True), {"google"}).sign_in is None
