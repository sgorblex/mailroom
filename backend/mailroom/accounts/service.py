"""A user's mail accounts as every front end handles them: listed, added, edited and removed. Only
the user's own: another user's account id is ``not_found``. Raises ``mailroom.errors.Refusal``."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import TYPE_CHECKING, Final, Literal

from pydantic import BaseModel, Field

from mailroom.accounts import app_data
from mailroom.accounts.handled import handled_follows, handled_mark, handled_marks
from mailroom.accounts.provider_sign_in import provider_servers, provider_tokens
from mailroom.accounts.store import (
    ACCOUNT_NAME_TAKEN,
    AccountError,
    AccountNotFound,
    accounts_with_password,
    load_accounts,
    password_account,
    save_account,
)
from mailroom.errors import SECRETS_KEY_MISSING, Refusal, RefusalKind
from mailroom.mail.connections import (
    PASSWORD_MISSING,
    PASSWORD_MISSING_TEXT,
    PasswordMissing,
    unusable,
)
from mailroom.mail.pool import DeadlineExceeded
from mailroom_core.config import AccountColour
from mailroom_core.mail import MESSAGES, STAR, MailError
from mailroom_core.mail import move_cap as core_move_cap
from mailroom_core.store import RevisionConflict, SettingsBusy

if TYPE_CHECKING:
    from collections.abc import Mapping

    from sqlalchemy.orm import Session

    from mailroom.accounts.store import UserAccounts
    from mailroom.context import AppContext
    from mailroom_core.config import AccountConfig, Limits
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.mail import HandledMark
    from mailroom_core.store import Json

logger = logging.getLogger(__name__)

Via = Literal["web", "mcp", "api"]
"""How a call came: the web, MCP, or the REST API with a personal API token."""
"""The front end a change came through, as its log line names it."""
ATTACHMENT_MAX_MB: Final = 25.0
"""The most a written message's attachments may total, whatever the user's limit: the upload
route's body limit (``client_max_body_size`` in ``web/nginx-default.conf``, and the host's proxy)
is fixed and must hold them."""
MOVE_MAX_MB: Final = 50.0
"""The most a message moved to another account may have, whatever the user's limit: it is held
whole in memory while it is copied."""


class StoredEndpoint(BaseModel):
    host: str
    port: int
    tls: Literal["implicit", "starttls"]


class StoredIdentity(BaseModel):
    address: str
    name: str | None = None
    default: bool = False


class StoredAccount(BaseModel):
    """What mailroom-core keeps of an account but its id and password, as listed: no limits, so
    an account written by mailroom-mcp or imported lists whatever its sizes."""

    name: str | None = None
    colour: AccountColour | None = None
    authserv_id: str | None = None
    login: str
    send_mode: Literal["off", "drafts", "approval", "direct"]
    imap: StoredEndpoint
    smtp: StoredEndpoint
    identities: Sequence[StoredIdentity]
    auto_approve: list[str] = []


class ListedAccount(StoredAccount):
    """Never the password: only whether one is stored."""

    id: int
    display_name: str
    """What to call the account: its ``name``, else its login. Read-only: an edit sends
    ``name``."""
    has_password: bool
    """For an account signed in through its provider: whether its sign-in is stored (false: sign
    in again)."""
    sign_in: Literal["google", "microsoft"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    """The provider the account signs in through; None, and left out, for a password."""
    run_filters: bool | None = Field(default=None, exclude_if=lambda value: value is None)
    """None, and left out, where the instance does not run filters."""
    attachment_max_mb: float
    """The user's limit on a written message's attachments, at most ``ATTACHMENT_MAX_MB``."""
    max_recipients: int
    """The user's limit on To, Cc and Bcc together."""
    handled: str = "star"
    """What the account keeps the Handled mark as: ``star``, ``keyword:<name>`` or
    ``label:<name>``."""
    handled_follows: bool = False
    """Whether ``handled`` is what the user's list of marks gave it, rather than their choice."""
    keywords: bool | None = None
    """Whether the account's server keeps keywords, so Handled can be kept as one (never on
    Gmail); None when not known: not asked (the REST listing and an answer to a change, which
    leave it to ``/accounts/keywords``), or the server did not answer the MCP listing."""


AGENT_ACCOUNT_FIELDS: Final = {
    "id",
    "name",
    "display_name",
    "login",
    "has_password",
    "run_filters",
    "send_mode",
    "identities",
    "handled",
    "keywords",
}
"""What an agent is given of an account: never its servers, nor whom it sends to unasked."""


def attachment_limit_mb(limits: Limits) -> float:
    return min(limits.attachment_max_mb, ATTACHMENT_MAX_MB)


def move_limit_mb(limits: Limits) -> float:
    return min(limits.move_max_mb, MOVE_MAX_MB)


def move_cap(limits: Limits) -> int:
    """The bytes a message moved to another account may have, at most ``MOVE_MAX_MB``: by the
    mail client and by a filter alike."""
    return core_move_cap(limits.model_copy(update={"move_max_mb": move_limit_mb(limits)}))


def account_not_found(*, coded: bool = False) -> Refusal:
    """An account id that is not the user's, the same for every front end and service (the mail
    routes keep the code: ``coded``)."""
    return Refusal("not_found", "not_found", "No such account.", coded=coded)


def require_subkey(subkey: SecretsSubkey | None) -> SecretsSubkey:
    if subkey is None:
        msg = "MAILROOM_SECRETS_KEY is not set: accounts cannot be added or used."
        raise Refusal("unavailable", SECRETS_KEY_MISSING, msg)
    return subkey


def require_account(ctx: AppContext, user_id: int, account_id: int) -> AccountConfig:
    """The user's account ``account_id``, within the caller's reach, or ``not_found``."""
    return account_among(ctx.accounts(user_id), account_id)


def account_among(accounts: UserAccounts, account_id: int) -> AccountConfig:
    """``require_account`` of accounts already loaded: for a caller that loads them before it
    reads its own rows, and so never asks for a second database connection while it holds
    one."""
    try:
        return accounts.account(account_id)
    except AccountNotFound:
        raise account_not_found() from None


def account_refusal(error: AccountError) -> Refusal:
    """A refused change to the settings document, its issues by field."""
    if error.code == SECRETS_KEY_MISSING:
        return Refusal("unavailable", error.code, str(error))
    issues = [{"path": list(issue.path), "message": issue.message} for issue in error.issues]
    # Another account's name is in the way, not a malformed account.
    kind: RefusalKind = "conflict" if error.code == ACCOUNT_NAME_TAKEN else "invalid"
    return Refusal(kind, error.code, str(error), issues=issues)


def _store_refusal(error: RevisionConflict | SettingsBusy) -> Refusal:
    if isinstance(error, RevisionConflict):
        msg = "The accounts changed meanwhile: reload and try again."
        return Refusal("conflict", "accounts_changed", msg)
    msg = "The accounts are being saved elsewhere: try again."
    return Refusal("unavailable", "accounts_busy", msg)


def _listed(
    account: AccountConfig,
    limits: Limits,
    *,
    has_password: bool,
    run_filters: bool | None,
    handled: HandledMark = STAR,
    handled_follows: bool = False,
    keywords: bool | None = None,
) -> ListedAccount:
    return ListedAccount.model_validate(
        {
            **account.model_dump(mode="json", exclude={"auth"}),
            "display_name": account.name or account.login,
            "has_password": has_password,
            "sign_in": account.auth.provider if account.auth.type == "xoauth2" else None,
            "run_filters": run_filters,
            "attachment_max_mb": attachment_limit_mb(limits),
            "max_recipients": limits.max_recipients,
            "handled": str(handled),
            "handled_follows": handled_follows,
            "keywords": keywords,
        }
    )


def _log(event: str, user_id: int, via: Via, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, "via": via, **extra})


def _run_filters_by_account(ctx: AppContext, db: Session, user_id: int) -> dict[int, bool] | None:
    """Each account's Run filters switch by id, or None where the instance does not run
    filters."""
    if not ctx.features.filters:
        return None
    return app_data.run_filters_by_account(db, user_id)


def _switch(by_account: dict[int, bool] | None, account_id: int) -> bool | None:
    """``account_id``'s Run filters switch from ``by_account``, off when it has no row; None
    where the instance does not run filters."""
    return None if by_account is None else by_account.get(account_id, False)


def listed_accounts(
    ctx: AppContext,
    db: Session,
    user_id: int,
    keywords: Mapping[int, bool | None] | None = None,
) -> list[ListedAccount]:
    """The user's accounts within the caller's reach, each with the send mode the caller gets and
    its ``keywords`` as given (the mail service's ``account_keywords``)."""
    store = ctx.store(user_id)
    passwords = accounts_with_password(store)
    settings = ctx.accounts(user_id).settings
    by_account = _run_filters_by_account(ctx, db, user_id)
    marks = handled_marks(db, user_id)
    follows = handled_follows(db, user_id)
    return [
        _listed(
            account,
            settings.limits,
            has_password=account.id in passwords,
            run_filters=_switch(by_account, account.id),
            handled=marks.get(account.id, STAR),
            handled_follows=account.id in follows,
            keywords=None if keywords is None else keywords.get(account.id),
        )
        for account in settings.account
    ]


def add_account(
    ctx: AppContext,
    user_id: int,
    fields: Mapping[str, Json],
    password: str,
    *,
    via: Via = "web",
) -> ListedAccount:
    """Add an account with ``fields`` (mailroom-core's account but its id and auth) and its
    password, sealed; it is given a new id."""
    key = require_subkey(ctx.subkey)
    raw = password_account(None, fields)
    store = ctx.store(user_id)
    try:
        account = save_account(store, key, raw, password, new=True)
    except AccountError as exc:
        raise account_refusal(exc) from None
    except (RevisionConflict, SettingsBusy) as exc:
        raise _store_refusal(exc) from None
    _log("account_added", user_id, via, account_id=account.id)
    limits = load_accounts(store).settings.limits
    run_filters = False if ctx.features.filters else None
    return _listed(account, limits, has_password=True, run_filters=run_filters)


def change_account(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account_id: int,
    fields: Mapping[str, Json],
    password: str | None,
    *,
    via: Via = "web",
) -> ListedAccount:
    """Replace ``account_id``'s ``fields``; ``password`` None keeps the stored one, and with it
    how the account signs in. An account signed in through its provider keeps the provider's
    servers, whatever ``fields`` say, so its token only ever goes to them; a password given makes
    it a password account again."""
    require_account(ctx, user_id, account_id)
    key = ctx.subkey if password is None else require_subkey(ctx.subkey)
    store = ctx.store(user_id)
    try:
        stored_auth = load_accounts(store).account(account_id).auth
    except AccountNotFound:
        raise account_not_found() from None
    kept_auth = None
    if stored_auth.type == "xoauth2" and password is None:
        fields = {**fields, **provider_servers(stored_auth.provider)}
        kept_auth = stored_auth.model_dump()
    raw = password_account(account_id, fields, kept_auth)
    try:
        account = save_account(store, key, raw, password, new=False)
    except AccountNotFound:
        raise account_not_found() from None
    except AccountError as exc:
        raise account_refusal(exc) from None
    except (RevisionConflict, SettingsBusy) as exc:
        raise _store_refusal(exc) from None
    ctx.drop_mail_connections(user_id, account_id)
    if stored_auth.type == "xoauth2" and password is not None:
        provider_tokens().forget(store.user_id, account_id)
    _log(
        "account_changed",
        user_id,
        via,
        account_id=account_id,
        password_changed=password is not None,
    )
    limits = load_accounts(store).settings.limits
    has_password = account_id in accounts_with_password(store)
    by_account = _run_filters_by_account(ctx, db, user_id)
    return _listed(
        account,
        limits,
        has_password=has_password,
        run_filters=_switch(by_account, account_id),
        handled=handled_mark(db, user_id, account_id),
        handled_follows=account_id in handled_follows(db, user_id),
    )


def remove_account(
    ctx: AppContext, db: Session, user_id: int, account_id: int, *, via: Via = "web"
) -> None:
    """Remove the account with its rule sets and the app's rows about it. A sign-in through the
    provider is not revoked there: Google would revoke every sign-in of the same address through
    this instance's client with it, another account's too."""
    require_account(ctx, user_id, account_id)
    store = ctx.store(user_id)
    try:
        auth = load_accounts(store).account(account_id).auth
    except AccountNotFound:
        raise account_not_found() from None
    try:
        app_data.forget_account(store, db, user_id, account_id)
    except AccountNotFound:
        raise account_not_found() from None
    except (RevisionConflict, SettingsBusy) as exc:
        raise _store_refusal(exc) from None
    ctx.drop_mail_connections(user_id, account_id)
    if auth.type == "xoauth2":
        provider_tokens().forget(store.user_id, account_id)
    _log("account_removed", user_id, via, account_id=account_id)


def try_login(ctx: AppContext, user_id: int, account_id: int) -> tuple[str, str] | None:
    """Log in to the account's IMAP server and out again on a connection of its own
    (mailroom-core's ``test_login``), under the mail pool's gates and deadline. None when it logged
    in; else why not, as a code and its fixed message: mailroom-core's (``auth_failed``,
    ``unreachable``, ``timeout``, ``busy``…) or the app's ``password_missing``. Refuses
    ``not_found``, and without the secrets key."""
    key = require_subkey(ctx.subkey)
    store = ctx.store(user_id)
    try:
        loaded = ctx.accounts(user_id)
        loaded.account(account_id)
        reason = unusable(store, key, account_id)
    except AccountNotFound:
        raise account_not_found() from None
    if reason is not None:
        return reason
    pool = ctx.mail_pool
    try:
        with pool.lease(ctx, user_id, loaded.revision) as connections:
            # On no account's gate: the login takes none of the account's pooled connections, and
            # at the deadline there is nothing of the account's to cut (its replies are bounded).
            pool.call(connections, user_id, (), lambda: connections.test_login(account_id))
    except MailError as error:
        return error.code, error.message
    except DeadlineExceeded:
        return "timeout", MESSAGES["timeout"]
    except PasswordMissing:
        return PASSWORD_MISSING, PASSWORD_MISSING_TEXT
    return None
