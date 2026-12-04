"""Mail accounts signed in through their provider (OAuth2), Google and Microsoft, instead of an app
password: the providers this instance has a client for, the sign-in flow and the tokens.

The flow is the authorization code grant with PKCE. ``begin`` stores it under the SHA-256 of its
``state``, for the signed-in user; ``complete`` takes that row once, refuses it for anyone else
(so a callback another site sends the browser to cannot add an account to the victim's), exchanges
the code and adds or updates the account. The ID token comes straight from the token endpoint over
TLS, so its signature is not checked (OpenID Connect Core 3.1.3.7): only its address is read, and
it must be the account's login.

The refresh token is the account's stored secret, sealed where a password is (``account_secrets``,
purpose ``password``). ``ProviderTokens`` turns it into access tokens, kept in memory per process
and refreshed two minutes before they expire. A provider that refuses the refresh token (revoked,
password changed, an app left in Google's *Testing*) drops it: the account then has no secret,
and everything that would log in stops as for a missing password, until the user signs in again.
Removing the account does not revoke the sign-in at the provider: Google revokes every token of
the same address and client together, so another account signed in to that address would stop.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal, cast, get_args
from urllib.parse import urlencode

import httpx
from sqlalchemy import delete, func, select

from mailroom.accounts.store import (
    AccountError,
    AccountNotFound,
    account_password,
    load_accounts,
    save_account,
)
from mailroom.config.public_url import public_url_from_env
from mailroom.models import AccountSignInState
from mailroom_core.crypto import seal_secret
from mailroom_core.store import SecretChanges

if TYPE_CHECKING:
    from collections.abc import Mapping

    from sqlalchemy.orm import Session

    from mailroom.config.public_url import PublicUrl
    from mailroom_core.config import AccountConfig
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.store import AccountStore, Json

logger = logging.getLogger(__name__)

ProviderName = Literal["google", "microsoft"]
PROVIDER_NAMES: Final = frozenset(get_args(ProviderName))

CALLBACK_PATH: Final = "/api/v1/accounts/oauth/callback"
STATE_TTL: Final = timedelta(minutes=10)
MAX_PENDING_PER_USER: Final = 10
MAX_STATE_LENGTH: Final = 512
MAX_CODE_LENGTH: Final = 4096
"""Longer ``state`` or ``code`` values in a callback are refused unread."""
_TIMEOUT_SECONDS: Final = 10.0
_MAX_DOCUMENT_BYTES: Final = 256 * 1024
_REFRESH_AHEAD_SECONDS: Final = 120
_KEEP_ROTATED_EVERY_SECONDS: Final = 24 * 3600
"""A provider that hands a new refresh token with each refresh (Microsoft) has it stored at most
this often: storing it changes the account's revision, which drops its connections. The token it
replaces stays valid meanwhile."""


@dataclass(frozen=True, slots=True)
class ProviderSpec:
    name: ProviderName
    label: str
    authorize_url: str
    token_url: str
    scopes: str
    authorize_params: tuple[tuple[str, str], ...]
    imap: Mapping[str, Json]
    smtp: Mapping[str, Json]
    authserv_id: str | None


SPECS: Final[Mapping[ProviderName, ProviderSpec]] = {
    "google": ProviderSpec(
        name="google",
        label="Google",
        authorize_url="https://accounts.google.com/o/oauth2/v2/auth",
        token_url="https://oauth2.googleapis.com/token",
        # The only scope that covers IMAP and SMTP; Google classes it as restricted.
        scopes="openid email https://mail.google.com/",
        # A refresh token on every consent, not only the first.
        authorize_params=(("access_type", "offline"), ("prompt", "consent")),
        imap={"host": "imap.gmail.com", "port": 993, "tls": "implicit"},
        smtp={"host": "smtp.gmail.com", "port": 465, "tls": "implicit"},
        authserv_id="mx.google.com",
    ),
    "microsoft": ProviderSpec(
        name="microsoft",
        label="Microsoft",
        authorize_url="https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        token_url="https://login.microsoftonline.com/common/oauth2/v2.0/token",
        scopes=(
            "openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All"
            " https://outlook.office.com/SMTP.Send"
        ),
        authorize_params=(("prompt", "select_account"),),
        imap={"host": "outlook.office365.com", "port": 993, "tls": "implicit"},
        smtp={"host": "smtp.office365.com", "port": 587, "tls": "starttls"},
        authserv_id=None,
    ),
}


def provider_servers(provider: ProviderName) -> dict[str, Json]:
    """The IMAP and SMTP servers an account signed in through ``provider`` uses: its token is
    for them, and goes to no other."""
    spec = SPECS[provider]
    return {"imap": dict(spec.imap), "smtp": dict(spec.smtp)}


def _env_names(provider: ProviderName) -> tuple[str, str]:
    upper = provider.upper()
    return f"MAILROOM_{upper}_CLIENT_ID", f"MAILROOM_{upper}_CLIENT_SECRET"


@dataclass(frozen=True, slots=True)
class ProviderClient:
    """This instance's OAuth client at one provider, registered by its operator."""

    spec: ProviderSpec
    client_id: str
    client_secret: str


def provider_clients_from_env(
    public_url: PublicUrl | None,
) -> dict[ProviderName, ProviderClient]:
    """The providers this instance has a client for: ``MAILROOM_<PROVIDER>_CLIENT_ID`` and
    ``_CLIENT_SECRET`` both set, and ``MAILROOM_PUBLIC_URL`` (the callback's origin). Half set up
    is off, with a warning."""
    found: dict[ProviderName, ProviderClient] = {}
    for name, spec in SPECS.items():
        id_env, secret_env = _env_names(name)
        client_id = os.environ.get(id_env, "").strip()
        client_secret = os.environ.get(secret_env, "").strip()
        if not (client_id or client_secret):
            continue
        if not (client_id and client_secret):
            logger.warning(
                "%s sign-in is off: set %s and %s together.", spec.label, id_env, secret_env
            )
            continue
        if public_url is None:
            logger.warning(
                "%s sign-in is off: it needs MAILROOM_PUBLIC_URL for its callback.", spec.label
            )
            continue
        found[name] = ProviderClient(spec, client_id, client_secret)
    return found


class ProviderError(Exception):
    """A provider exchange that failed. ``code``: ``refused`` (the provider will not take this
    code or refresh token again: sign in again) or ``unavailable``. ``message`` is for the log
    only: it never carries a token."""

    def __init__(self, code: Literal["refused", "unavailable"], message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True, slots=True)
class Grant:
    refresh_token: str
    access_token: str
    expires_at: float
    """``time.monotonic()`` when the access token expires."""
    address: str
    """The address the provider signed in, from the ID token."""


@dataclass(slots=True)
class _Held:
    access_token: str
    expires_at: float
    secret_hash: str
    """Of the refresh token it came from: a secret changed since makes it stale."""


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _read_json(response: httpx.Response) -> dict[str, Any]:
    body = bytearray()
    for chunk in response.iter_bytes():
        body.extend(chunk)
        if len(body) > _MAX_DOCUMENT_BYTES:
            msg = "the token endpoint answered too much"
            raise ProviderError("unavailable", msg)
    try:
        document = json.loads(bytes(body))
    except ValueError as exc:
        msg = "the token endpoint did not answer JSON"
        raise ProviderError("unavailable", msg) from exc
    if not isinstance(document, dict):
        msg = "the token endpoint did not answer a JSON object"
        raise ProviderError("unavailable", msg)
    return document


def _id_token_address(id_token: object) -> str | None:
    """The address an ID token names: ``email`` (unless ``email_verified`` is false), else
    Microsoft's ``preferred_username`` when it is one. Unverified: see the module's text."""
    if not isinstance(id_token, str) or id_token.count(".") != 2:
        return None
    payload = id_token.split(".")[1]
    try:
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except ValueError:
        return None
    if not isinstance(claims, dict):
        return None
    for claim in ("email", "preferred_username"):
        value = claims.get(claim)
        if isinstance(value, str) and "@" in value:
            if claim == "email" and claims.get("email_verified") is False:
                return None
            return value.strip()
    return None


class ProviderTokens:
    """Token exchanges with the providers this instance has clients for, and the access tokens
    they gave, per account, in memory. Thread-safe."""

    def __init__(
        self,
        clients: Mapping[ProviderName, ProviderClient],
        redirect_uri: str | None,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        """``transport`` is for tests (``httpx.MockTransport``): the network is never reached."""
        self.clients: Final = dict(clients)
        self.redirect_uri: Final = redirect_uri
        self._client = httpx.Client(timeout=_TIMEOUT_SECONDS, transport=transport)
        self._lock = threading.Lock()
        self._held: dict[tuple[str, int], _Held] = {}
        self._account_locks: dict[tuple[str, int], threading.Lock] = {}
        self._kept_at: dict[tuple[str, int], float] = {}

    def client(self, provider: str) -> ProviderClient | None:
        return next((c for name, c in self.clients.items() if name == provider), None)

    def _post(self, client: ProviderClient, form: Mapping[str, str]) -> dict[str, Any]:
        data = {**form, "client_id": client.client_id, "client_secret": client.client_secret}
        try:
            with self._client.stream(
                "POST", client.spec.token_url, data=data, headers={"Accept": "application/json"}
            ) as response:
                status = response.status_code
                document = _read_json(response)
        except httpx.HTTPError as exc:
            msg = f"the token endpoint failed ({type(exc).__name__})"
            raise ProviderError("unavailable", msg) from exc
        if status == httpx.codes.OK:
            return document
        error = document.get("error")
        msg = f"the token endpoint refused ({status}, {error!r})"
        # invalid_client and the like are the operator's setup, not this account's grant.
        code: Literal["refused", "unavailable"] = (
            "refused" if error in {"invalid_grant", "unauthorized_client"} else "unavailable"
        )
        raise ProviderError(code, msg)

    def exchange(self, provider: ProviderName, code: str, verifier: str) -> Grant:
        """The tokens the provider gives for ``code``; raises ``ProviderError``."""
        client = self.clients[provider]
        if self.redirect_uri is None:
            msg = "no redirect URI"
            raise ProviderError("unavailable", msg)
        document = self._post(
            client,
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri,
                "code_verifier": verifier,
            },
        )
        refresh_token, access_token = document.get("refresh_token"), document.get("access_token")
        if not isinstance(refresh_token, str) or not refresh_token:
            msg = "no refresh token"
            raise ProviderError("refused", msg)
        if not isinstance(access_token, str) or not access_token:
            msg = "no access token"
            raise ProviderError("unavailable", msg)
        address = _id_token_address(document.get("id_token"))
        if address is None:
            msg = "the ID token names no verified address"
            raise ProviderError("refused", msg)
        return Grant(refresh_token, access_token, _expiry(document), address)

    def access_token(
        self, store: AccountStore, subkey: SecretsSubkey, account: AccountConfig, secret: str
    ) -> str:
        """An access token for ``account`` (signed in through its provider), from the one held
        while it lasts, else refreshed with ``secret``, its stored refresh token. A refresh the
        provider refuses drops the stored token and raises ``ProviderError("refused")``."""
        provider = account.auth.provider if account.auth.type == "xoauth2" else None
        client = None if provider is None else self.clients.get(provider)
        if client is None:
            msg = "this instance has no client for the account's provider"
            raise ProviderError("unavailable", msg)
        key = (store.user_id, account.id)
        secret_hash = _sha256(secret)
        with self._lock:
            account_lock = self._account_locks.setdefault(key, threading.Lock())
        with account_lock:
            held = self._held.get(key)
            now = time.monotonic()
            if (
                held is not None
                and held.secret_hash == secret_hash
                and held.expires_at - _REFRESH_AHEAD_SECONDS > now
            ):
                return held.access_token
            try:
                document = self._post(
                    client, {"grant_type": "refresh_token", "refresh_token": secret}
                )
            except ProviderError as exc:
                if exc.code == "refused":
                    self._held.pop(key, None)
                    _drop_secret(store, subkey, account.id, secret)
                    logger.info(
                        "account_sign_in_expired",
                        extra={
                            "event": "account_sign_in_expired",
                            "user_id": store.user_id,
                            "account_id": account.id,
                            "provider": provider,
                        },
                    )
                raise
            access_token = document.get("access_token")
            if not isinstance(access_token, str) or not access_token:
                msg = "no access token"
                raise ProviderError("unavailable", msg)
            rotated = document.get("refresh_token")
            if isinstance(rotated, str) and rotated and rotated != secret:
                kept_at = self._kept_at.get(key)
                due = kept_at is None or now - kept_at >= _KEEP_ROTATED_EVERY_SECONDS
                if due and _replace_secret(store, subkey, account.id, secret, rotated):
                    self._kept_at[key] = now
                    secret_hash = _sha256(rotated)
            self._held[key] = _Held(access_token, _expiry(document), secret_hash)
            return access_token

    def forget(self, user_id: str, account_id: int) -> None:
        """Drop the access token held for the account (removed, or signed in afresh)."""
        with self._lock:
            self._held.pop((user_id, account_id), None)
            self._kept_at.pop((user_id, account_id), None)


def _expiry(document: Mapping[str, Any]) -> float:
    expires_in = document.get("expires_in")
    seconds = expires_in if isinstance(expires_in, int) and expires_in > 0 else 3600
    return time.monotonic() + seconds


def _drop_secret(store: AccountStore, subkey: SecretsSubkey, account_id: int, secret: str) -> None:
    """Remove the account's stored refresh token, unless it changed meanwhile (signed in again)."""
    current = load_accounts(store)
    if account_password(store, subkey, account_id) != secret:
        return
    try:
        store.save_settings(current.doc, current.revision, SecretChanges(remove=[account_id]))
    except Exception as exc:
        logger.info("The refused sign-in could not be dropped (%s).", type(exc).__name__)


def _replace_secret(
    store: AccountStore, subkey: SecretsSubkey, account_id: int, old: str, new: str
) -> bool:
    """Store ``new`` as the account's refresh token in place of ``old``, unless it changed
    meanwhile. Whether it was stored."""
    current = load_accounts(store)
    if account_password(store, subkey, account_id) != old:
        return False
    sealed = seal_secret(
        subkey, account_id, "password", new, former_slug=store.former_slugs().get(account_id)
    )
    try:
        store.save_settings(current.doc, current.revision, SecretChanges(set={account_id: sealed}))
    except Exception as exc:
        logger.info("The new refresh token could not be stored (%s).", type(exc).__name__)
        return False
    return True


_tokens: ProviderTokens | None = None
_tokens_lock = threading.Lock()


def provider_tokens() -> ProviderTokens:
    """This process's ``ProviderTokens``, made from the environment on first use."""
    global _tokens  # noqa: PLW0603 -- one per process, as its cache must be
    with _tokens_lock:
        if _tokens is None:
            public_url = public_url_from_env()
            _tokens = ProviderTokens(
                provider_clients_from_env(public_url),
                None if public_url is None else public_url.url(CALLBACK_PATH),
            )
        return _tokens


def set_provider_tokens(tokens: ProviderTokens | None) -> None:
    """Replace this process's ``ProviderTokens`` (tests); None makes it again from the
    environment on next use."""
    global _tokens  # noqa: PLW0603
    with _tokens_lock:
        _tokens = tokens


# The flow.

SignInErrorCode = Literal[
    "state_invalid", "denied", "failed", "unavailable", "other_address", "busy", "not_found"
]


class SignInError(Exception):
    """Why a sign-in did not add or update the account; ``account_id`` the one it was for."""

    def __init__(self, code: SignInErrorCode, account_id: int | None = None) -> None:
        super().__init__(code)
        self.code: SignInErrorCode = code
        self.account_id = account_id


def _code_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def begin(
    db: Session,
    tokens: ProviderTokens,
    user_id: int,
    provider: ProviderName,
    *,
    login_hint: str,
    account_id: int | None = None,
    draft: Mapping[str, Json] | None = None,
) -> str:
    """Store a new flow for ``user_id`` and return the provider's URL to send the browser to.
    ``account_id`` signs an existing account in, ``draft`` (its fields but login and servers)
    adds a new one. Raises ``SignInError("busy")`` past ``MAX_PENDING_PER_USER`` flows."""
    client = tokens.clients[provider]
    if tokens.redirect_uri is None:
        raise SignInError("unavailable", account_id)
    now = datetime.now(UTC)
    db.execute(delete(AccountSignInState).where(AccountSignInState.expires_at <= now))
    pending = db.scalar(
        select(func.count())
        .select_from(AccountSignInState)
        .where(AccountSignInState.user_id == user_id)
    )
    if (pending or 0) >= MAX_PENDING_PER_USER:
        db.commit()
        raise SignInError("busy", account_id)
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    db.add(
        AccountSignInState(
            state_hash=_sha256(state),
            user_id=user_id,
            provider=provider,
            code_verifier=verifier,
            account_id=account_id,
            draft=None if draft is None else dict(draft),
            expires_at=now + STATE_TTL,
        )
    )
    db.commit()
    params = {
        "response_type": "code",
        "client_id": client.client_id,
        "redirect_uri": tokens.redirect_uri,
        "scope": client.spec.scopes,
        "state": state,
        "code_challenge": _code_challenge(verifier),
        "code_challenge_method": "S256",
        "login_hint": login_hint,
        **dict(client.spec.authorize_params),
    }
    return f"{client.spec.authorize_url}?{urlencode(params)}"


def _take_state(db: Session, user_id: int, state: str | None) -> AccountSignInState:
    """The flow ``state`` names, deleted on the spot so it cannot be replayed whatever follows;
    another user's is refused as none."""
    if not state or len(state) > MAX_STATE_LENGTH:
        raise SignInError("state_invalid")
    row = db.scalar(
        select(AccountSignInState)
        .where(AccountSignInState.state_hash == _sha256(state))
        .with_for_update()
    )
    if row is None or row.user_id != user_id:
        if row is not None:
            db.rollback()
        raise SignInError("state_invalid")
    db.delete(row)
    db.commit()
    if row.expires_at <= datetime.now(UTC):
        raise SignInError("state_invalid", row.account_id)
    return row


@dataclass(frozen=True, slots=True)
class Completed:
    account: AccountConfig
    new: bool


def _same_address(a: str, b: str) -> bool:
    return a.strip().casefold() == b.strip().casefold()


def complete(
    db: Session,
    tokens: ProviderTokens,
    store: AccountStore,
    subkey: SecretsSubkey | None,
    user_id: int,
    *,
    state: str | None,
    code: str | None,
    error: str | None,
) -> Completed:
    """Finish the flow the provider's callback names: add the new account, or sign the existing
    one in (switching it to the provider). Raises ``SignInError``, ``AccountError`` (the draft
    no longer saves), or mailroom-core's ``RevisionConflict`` / ``SettingsBusy``."""
    row = _take_state(db, user_id, state)
    account_id = row.account_id
    if error:
        raise SignInError("denied", account_id)
    if not code or len(code) > MAX_CODE_LENGTH or row.provider not in PROVIDER_NAMES:
        raise SignInError("failed", account_id)
    provider: ProviderName = "google" if row.provider == "google" else "microsoft"
    if provider not in tokens.clients:
        raise SignInError("unavailable", account_id)
    if subkey is None:
        msg = "MAILROOM_SECRETS_KEY is not set, so no sign-in can be stored."
        raise AccountError(msg, "secrets_key_missing")
    try:
        grant = tokens.exchange(provider, code, row.code_verifier)
    except ProviderError as exc:
        logger.warning(
            "account_sign_in_failed: %s",
            exc.message,
            extra={"event": "account_sign_in_failed", "user_id": user_id, "outcome": exc.code},
        )
        failed: SignInErrorCode = "unavailable" if exc.code == "unavailable" else "failed"
        raise SignInError(failed, account_id) from exc
    spec = SPECS[provider]
    auth: dict[str, Json] = {"type": "xoauth2", "provider": provider}
    if account_id is None:
        draft = cast("dict[str, Json]", dict(row.draft or {}))
        expected = draft.get("login")
        if isinstance(expected, str) and expected and not _same_address(expected, grant.address):
            raise SignInError("other_address")
        identities = draft.get("identities") or [{"address": grant.address}]
        raw: dict[str, Json] = {
            **draft,
            "login": grant.address,
            **provider_servers(provider),
            "identities": identities,
            "auth": auth,
        }
        if spec.authserv_id is not None and "authserv_id" not in draft:
            raw["authserv_id"] = spec.authserv_id
        account = save_account(store, subkey, raw, grant.refresh_token, new=True)
    else:
        current = load_accounts(store)
        try:
            existing = current.account(account_id)
        except AccountNotFound:
            raise SignInError("not_found", account_id) from None
        if not _same_address(existing.login, grant.address):
            raise SignInError("other_address", account_id)
        stored = next(
            acc
            for acc in current.raw_accounts()
            if isinstance(acc, dict) and acc.get("id") == account_id
        )
        assert isinstance(stored, dict)
        try:
            account = save_account(
                store,
                subkey,
                {**stored, **provider_servers(provider), "auth": auth},
                grant.refresh_token,
                new=False,
            )
        except AccountNotFound:
            raise SignInError("not_found", account_id) from None
        tokens.forget(store.user_id, account_id)
    logger.info(
        "account_signed_in",
        extra={
            "event": "account_signed_in",
            "user_id": user_id,
            "account_id": account.id,
            "provider": provider,
            "new": account_id is None,
        },
    )
    return Completed(account=account, new=account_id is None)
