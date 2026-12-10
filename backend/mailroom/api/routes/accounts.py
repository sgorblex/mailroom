"""Each user's mail accounts: list, add, edit, remove, test the login, read the quota and the
servers' keywords, choose what it keeps Handled as, keep each identity's signatures and the
account's vacation reply. Only the signed-in user's own: another user's account id is a 404."""

from __future__ import annotations

import logging
from datetime import date
from typing import TYPE_CHECKING, Annotated, Literal
from urllib.parse import urlencode

from fastapi import APIRouter, Path, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from mailroom.accounts import provider_sign_in, service
from mailroom.accounts.autoconfig import (
    Autoconfig,
    AutoconfigAnswer,
    address_domain,
    with_sign_in,
)
from mailroom.accounts.service import (
    AGENT_ACCOUNT_FIELDS,
    ListedAccount,
    StoredAccount,
    StoredEndpoint,
    StoredIdentity,
)
from mailroom.accounts.store import AccountError
from mailroom.api.continue_page import continue_to
from mailroom.api.deps import AccountId, Context, CurrentUser, DbSession
from mailroom.api.token_access import ACCOUNT_GROUPS, open_to_tokens
from mailroom.errors import Refusal
from mailroom.filters.handled import (
    HandledOrderSetting,
    HandledSetting,
    change_handled,
    change_handled_order,
    follow_handled_order,
    handled_order_setting,
    handled_setting,
    planned_handled_order,
    settle_handled,
)
from mailroom.mail import service as mail
from mailroom.mail import signatures, vacation
from mailroom_core.config import MAX_SAFE_INTEGER, AccountColour
from mailroom_core.mail import MAX_HANDLED_NAME
from mailroom_core.store import RevisionConflict, SettingsBusy

if TYPE_CHECKING:
    from mailroom_core.mail import QuotaUsage
    from mailroom_core.store import Json

logger = logging.getLogger(__name__)

accounts_router = APIRouter(prefix="/accounts")
sign_in_callback_router = APIRouter(prefix="/accounts/oauth")
"""The provider's callback, outside the routes that need the session (``finish_sign_in`` does)."""

SignatureId = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]

# Long enough for an app password or an OAuth token pasted in.
MAX_SECRET_LENGTH = 4096


class EndpointBody(StoredEndpoint):
    host: str = Field(max_length=255)


class IdentityBody(StoredIdentity):
    address: str = Field(max_length=320)
    name: str | None = Field(default=None, max_length=200)


class AccountFields(StoredAccount):
    """An account as the user sends it: the same, bounded; mailroom-core's models check it."""

    name: str | None = Field(default=None, max_length=64)
    authserv_id: str | None = Field(default=None, max_length=253)
    login: str = Field(max_length=320)
    imap: EndpointBody
    smtp: EndpointBody
    identities: list[IdentityBody] = Field(max_length=50)
    auto_approve: list[str] = Field(default=[], max_length=200)


class NewAccount(AccountFields):
    password: str = Field(min_length=1, max_length=MAX_SECRET_LENGTH)


class AccountUpdate(AccountFields):
    password: str | None = Field(default=None, min_length=1, max_length=MAX_SECRET_LENGTH)
    """Absent: keep the stored one."""


class SignInDraft(BaseModel):
    """A new account's fields as the form has them, before its provider's sign-in: its login and
    servers come from the provider."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=64)
    colour: AccountColour | None = None
    login: str = Field(max_length=320)
    """The address to sign in as: the provider's must be it."""
    send_mode: Literal["off", "drafts", "approval", "direct"]
    identities: list[IdentityBody] = Field(default=[], max_length=50)
    auto_approve: list[str] = Field(default=[], max_length=200)


class SignInStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: Literal["google", "microsoft"]
    account_id: int | None = None
    """An existing account to sign in again, or to switch to the provider."""
    account: SignInDraft | None = None
    """A new account; exactly one of the two."""


class SignInStarted(BaseModel):
    url: str
    """The provider's page to send the browser to."""


class LoginTest(BaseModel):
    ok: bool
    code: str | None = None
    message: str | None = None


class AccountKeywords(BaseModel):
    account_id: int
    keywords: bool | None
    """Whether the account's server keeps keywords, so Handled can be kept as one (never on
    Gmail); null when not known: it cannot log in, failed lately or did not answer in time."""


class Usage(BaseModel):
    used: int
    limit: int

    @classmethod
    def of(cls, usage: QuotaUsage | None) -> Usage | None:
        return None if usage is None else cls(used=usage.used, limit=usage.limit)


class AccountQuota(BaseModel):
    """Both null when the server keeps no quota (no QUOTA) or limits neither."""

    account_id: int
    storage: Usage | None
    """In bytes."""
    messages: Usage | None


class Signature(BaseModel):
    id: int
    name: str
    html: str
    """Sanitised as an outgoing message's HTML is, without images."""
    text: str
    """``html`` as a message's text part has it."""
    default: bool
    """Messages from the identity start with it; at most one of an identity's."""


class IdentitySignatures(BaseModel):
    address: str
    signatures: list[Signature]


class SignatureChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(
        min_length=1, max_length=signatures.MAX_SIGNATURE_NAME, pattern=r"^[^\x00-\x1f\x7f]+$"
    )
    html: str = Field(max_length=signatures.MAX_SIGNATURE_CHARS)
    default: bool
    """True takes the place of the identity's default; false leaves it without one, if this was."""


class NewSignature(SignatureChange):
    address: str = Field(max_length=320)


class HandledChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mark: str | None = Field(max_length=MAX_HANDLED_NAME + 16)
    """``star``, ``keyword:<name>`` or ``label:<name>``; null follows the user's list."""
    rule_sets: list[int] = Field(default=[], max_length=1000)
    """The rule sets whose meaning changes, as the user was shown them."""


class HandledOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order: list[Annotated[str, Field(max_length=MAX_HANDLED_NAME + 16)]] = Field(max_length=3)
    """One ``star``, one ``keyword:<name>`` and one ``label:<name>``, in the user's order."""
    rule_sets: list[int] = Field(default=[], max_length=1000)
    """The rule sets whose meaning changes, as the user was shown them."""


class VacationReply(BaseModel):
    """An account's vacation reply; off, with an empty subject and text, until set."""

    enabled: bool
    starts_on: date | None
    ends_on: date | None
    """The first and last day it answers, in the user's time zone; null: open."""
    subject: str
    html: str
    """Sanitised as an outgoing message's HTML is, without images."""
    text: str
    """``html`` as the reply's text part has it."""
    identity: str | None
    """The identity it goes from; null: the one each message was addressed to."""
    answering: bool
    """Whether it answers today: on, and today is one of its days."""
    indexed: bool
    """Whether new mail reaches it: replies are queued from the index's sync of INBOX (on Gmail,
    All Mail), so that folder must be on the index and synced."""


class VacationChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    starts_on: date | None = None
    ends_on: date | None = None
    subject: str = Field(default="", max_length=vacation.MAX_SUBJECT_CHARS)
    html: str = Field(default="", max_length=vacation.MAX_VACATION_CHARS)
    identity: str | None = Field(default=None, max_length=320)


def _vacation_reply(
    settings: vacation.VacationSettings, today: date, *, indexed: bool
) -> VacationReply:
    return VacationReply(
        enabled=settings.enabled,
        starts_on=settings.starts_on,
        ends_on=settings.ends_on,
        subject=settings.subject,
        html=settings.html,
        text=settings.text,
        identity=settings.identity,
        answering=vacation.answers_on(settings, today),
        indexed=indexed,
    )


def _fields(body: AccountFields) -> dict[str, Json]:
    fields: dict[str, Json] = body.model_dump(mode="json", exclude={"password"}, exclude_none=True)
    return fields


@accounts_router.get("", response_model=list[ListedAccount])
@open_to_tokens(*ACCOUNT_GROUPS)
def accounts(ctx: Context, db: DbSession, user: CurrentUser) -> list[ListedAccount] | JSONResponse:
    """The user's accounts, without logging in to any of them: ``keywords`` is null, asked of the
    servers by ``/accounts/keywords``. A token gets what MCP's ``accounts_list`` gives of each."""
    listed = service.listed_accounts(ctx, db, user.id)
    if ctx.origin.agent:
        return JSONResponse(
            [a.model_dump(mode="json", include=AGENT_ACCOUNT_FIELDS) for a in listed]
        )
    return listed


@accounts_router.get("/keywords")
@open_to_tokens(*ACCOUNT_GROUPS)
def accounts_keywords(ctx: Context, db: DbSession, user: CurrentUser) -> list[AccountKeywords]:
    """Whether each of the user's accounts keeps keywords, in the accounts' order: asked of its
    server (kept while the user's connections last), a few seconds at most. A new account that
    answers gets the Handled mark of the user's list (``settle_handled``)."""
    found = mail.account_keywords(ctx, user.id)
    settle_handled(
        ctx, db, user.id, [account for account, kept in found.items() if kept is not None]
    )
    return [AccountKeywords(account_id=account, keywords=kept) for account, kept in found.items()]


@accounts_router.get("/handled-order")
def accounts_handled_order(db: DbSession, user: CurrentUser) -> HandledOrderSetting:
    """The user's list of Handled marks: each account following it keeps the first its server
    can."""
    return handled_order_setting(db, user.id)


@accounts_router.post("/handled-order/plan")
def plan_accounts_handled_order(
    body: HandledOrder, ctx: Context, db: DbSession, user: CurrentUser
) -> HandledOrderSetting:
    """What keeping ``order`` would change: the accounts following it, and their rule sets."""
    return planned_handled_order(ctx, db, user.id, body.order)


@accounts_router.put("/handled-order")
def change_accounts_handled_order(
    body: HandledOrder, ctx: Context, db: DbSession, user: CurrentUser
) -> HandledOrderSetting:
    """Keep ``order``: ``handled_rule_sets`` (409) unless ``rule_sets`` names every rule set whose
    meaning changes."""
    return change_handled_order(ctx, db, user.id, body.order, body.rule_sets)


@accounts_router.get("/autoconfig")
async def autoconfig(
    request: Request, user: CurrentUser, address: Annotated[str, Query(max_length=320)]
) -> AutoconfigAnswer:
    """Suggested servers for ``address``, or ``suggestion`` null; looked up, never stored.
    ``invalid_address`` (400) for no address, ``autoconfig_busy`` (429) past the user's limit."""
    domain = address_domain(address)
    if domain is None:
        msg = "Not an email address."
        raise Refusal("invalid", "invalid_address", msg)
    lookups: Autoconfig = request.app.state.autoconfig
    if not lookups.limit.allow(f"user:{user.id}"):
        msg = "Too many lookups: try again in a minute."
        raise Refusal("busy", "autoconfig_busy", msg)
    suggestion = await lookups.lookup(domain)
    logger.info(
        "account_autoconfig",
        extra={
            "event": "account_autoconfig",
            "user_id": user.id,
            "outcome": "none" if suggestion is None else suggestion.source,
        },
    )
    if suggestion is not None:
        suggestion = with_sign_in(suggestion, provider_sign_in.provider_tokens().clients)
    return AutoconfigAnswer(domain=domain, suggestion=suggestion)


@accounts_router.get("/oauth/providers")
def sign_in_providers(user: CurrentUser) -> list[Literal["google", "microsoft"]]:
    """The providers an account can sign in through on this instance (an OAuth client set up)."""
    del user
    return sorted(provider_sign_in.provider_tokens().clients)


@accounts_router.post("/oauth/start")
def start_sign_in(
    body: SignInStart, ctx: Context, db: DbSession, user: CurrentUser
) -> SignInStarted:
    """Start signing an account in through its provider: the URL to send the browser to, which
    comes back to ``/accounts/oauth/callback``. ``sign_in_unavailable`` (409) when the instance
    has no client for the provider, ``sign_in_busy`` (429) past the flows one user may have."""
    tokens = provider_sign_in.provider_tokens()
    if body.provider not in tokens.clients:
        msg = "This instance cannot sign in through that provider."
        raise Refusal("conflict", "sign_in_unavailable", msg)
    if (body.account_id is None) == (body.account is None):
        msg = "Name an account or describe a new one."
        raise Refusal("invalid", "invalid_sign_in", msg)
    if body.account_id is not None:
        login_hint = service.require_account(ctx, user.id, body.account_id).login
        draft = None
    else:
        assert body.account is not None
        login_hint = body.account.login
        draft = body.account.model_dump(mode="json", exclude_none=True)
    try:
        url = provider_sign_in.begin(
            db,
            tokens,
            user.id,
            body.provider,
            login_hint=login_hint,
            account_id=body.account_id,
            draft=draft,
        )
    except provider_sign_in.SignInError:
        msg = "Too many sign-ins under way: finish or wait for one."
        raise Refusal("busy", "sign_in_busy", msg) from None
    return SignInStarted(url=url)


type SignInState = Annotated[str | None, Query(max_length=provider_sign_in.MAX_STATE_LENGTH)]
type SignInCode = Annotated[str | None, Query(max_length=provider_sign_in.MAX_CODE_LENGTH)]
type SignInProviderError = Annotated[str | None, Query(max_length=200)]


@sign_in_callback_router.get("/callback")
def sign_in_callback(
    state: SignInState = None, code: SignInCode = None, error: SignInProviderError = None
) -> HTMLResponse:
    """Where the provider sends the browser back, without the session: its cookie is
    ``SameSite=Strict``, so the browser withholds it at the end of the provider's cross-site
    redirect. A page that goes on, from this site, to ``/accounts/oauth/finish``, which has it."""
    query = {
        name: value
        for name, value in (("state", state), ("code", code), ("error", error))
        if value is not None
    }
    return continue_to(f"/api/v1/accounts/oauth/finish?{urlencode(query)}")


@accounts_router.get("/oauth/finish")
def finish_sign_in(
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    state: SignInState = None,
    code: SignInCode = None,
    error: SignInProviderError = None,
) -> RedirectResponse:
    """Where the callback's page goes on to, with the session: adds or signs the account in, then
    goes to its settings (``?signed_in=<provider>``); on a failure, to the accounts
    (``?sign_in_error=<code>``) or the account's settings."""
    try:
        done = provider_sign_in.complete(
            db,
            provider_sign_in.provider_tokens(),
            ctx.store(user.id),
            ctx.subkey,
            user.id,
            state=state,
            code=code,
            error=error,
        )
    except provider_sign_in.SignInError as failure:
        return _sign_in_redirect(failure.account_id, sign_in_error=failure.code)
    except AccountError as exc:
        logger.info(
            "account_sign_in_refused",
            extra={"event": "account_sign_in_refused", "user_id": user.id, "outcome": exc.code},
        )
        return _sign_in_redirect(None, sign_in_error="failed")
    except RevisionConflict, SettingsBusy:
        return _sign_in_redirect(None, sign_in_error="busy")
    if done.new:
        follow_handled_order(db, user.id, done.account.id)
        db.commit()
    else:
        ctx.drop_mail_connections(user.id, done.account.id)
    provider = done.account.auth.provider if done.account.auth.type == "xoauth2" else ""
    return _sign_in_redirect(done.account.id, signed_in=provider)


def _sign_in_redirect(account_id: int | None, **query: str) -> RedirectResponse:
    path = "/settings/accounts" if account_id is None else f"/settings/accounts/{account_id}"
    return RedirectResponse(f"{path}?{urlencode(query)}", status_code=303)


@accounts_router.post("", status_code=201)
def add_account(body: NewAccount, ctx: Context, db: DbSession, user: CurrentUser) -> ListedAccount:
    added = service.add_account(ctx, user.id, _fields(body), body.password)
    mark = follow_handled_order(db, user.id, added.id)
    db.commit()
    return added.model_copy(update={"handled": str(mark), "handled_follows": True})


@accounts_router.put("/{account_id}")
def change_account(
    account_id: AccountId, body: AccountUpdate, ctx: Context, db: DbSession, user: CurrentUser
) -> ListedAccount:
    return service.change_account(ctx, db, user.id, account_id, _fields(body), body.password)


@accounts_router.delete("/{account_id}", status_code=204)
def delete_account(account_id: AccountId, ctx: Context, db: DbSession, user: CurrentUser) -> None:
    service.remove_account(ctx, db, user.id, account_id)


@accounts_router.post("/{account_id}/test")
def test_account(account_id: AccountId, ctx: Context, user: CurrentUser) -> LoginTest:
    """Log in to IMAP and out again. A refused login is an answer, not an error: ``ok`` false."""
    failure = service.try_login(ctx, user.id, account_id)
    if failure is not None:
        code, message = failure
        _log_test(user.id, account_id, code)
        return LoginTest(ok=False, code=code, message=message)
    _log_test(user.id, account_id, "ok")
    return LoginTest(ok=True)


@accounts_router.get("/{account_id}/quota")
def account_quota(
    account_id: AccountId, request: Request, ctx: Context, user: CurrentUser
) -> AccountQuota:
    """The quota the account's INBOX falls under, as its server said it at most 10 minutes ago;
    a mailbox failure is the mail client's refusal."""
    found = mail.quota(ctx, user.id, account_id, request.app.state.quotas)
    return AccountQuota(
        account_id=account_id,
        storage=None if found is None else Usage.of(found.storage),
        messages=None if found is None else Usage.of(found.messages),
    )


@accounts_router.get("/{account_id}/handled")
def account_handled(
    account_id: AccountId, ctx: Context, db: DbSession, user: CurrentUser
) -> HandledSetting:
    """What the account keeps the Handled mark as, and the rule sets whose meaning follows it."""
    return handled_setting(ctx, db, user.id, account_id)


@accounts_router.put("/{account_id}/handled")
def change_account_handled(
    account_id: AccountId, body: HandledChange, ctx: Context, db: DbSession, user: CurrentUser
) -> HandledSetting:
    """Keep the Handled mark as ``mark``: ``handled_unsupported`` (400) where its server cannot,
    ``handled_rule_sets`` (409) unless ``rule_sets`` names every rule set whose meaning changes."""
    return change_handled(ctx, db, user.id, account_id, body.mark, body.rule_sets)


@accounts_router.get("/{account_id}/signatures")
def account_signatures(
    account_id: AccountId, ctx: Context, db: DbSession, user: CurrentUser
) -> list[IdentitySignatures]:
    """Each of the account's identities, in its order, with its signatures, oldest first."""
    account = service.require_account(ctx, user.id, account_id)
    kept = signatures.kept_signatures(db, user.id, account_id)
    return [
        IdentitySignatures(
            address=identity.address,
            signatures=[_signature(each) for each in kept.get(identity.address.lower(), [])],
        )
        for identity in account.identities
    ]


@accounts_router.post("/{account_id}/signatures", status_code=201)
def add_signature(
    account_id: AccountId, body: NewSignature, ctx: Context, db: DbSession, user: CurrentUser
) -> Signature:
    """A signature of the identity, sanitised. ``identity_not_found``
    (404) for an address that is none of the account's identities, ``signature_name_taken`` and
    ``too_many_signatures`` (409), ``signature_empty`` (400)."""
    account = service.require_account(ctx, user.id, account_id)
    if all(i.address.lower() != body.address.lower() for i in account.identities):
        msg = "No such identity on this account."
        raise Refusal("not_found", "identity_not_found", msg, coded=True)
    added = signatures.add_signature(
        db,
        user.id,
        account_id,
        body.address,
        name=body.name,
        html=body.html,
        default=body.default,
    )
    _log_signature(user.id, account_id, "added")
    return _signature(added)


@accounts_router.put("/{account_id}/signatures/{signature_id}")
def change_signature(
    account_id: AccountId,
    signature_id: SignatureId,
    body: SignatureChange,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> Signature:
    """The signature changed, sanitised. ``signature_not_found`` (404), else as adding one."""
    service.require_account(ctx, user.id, account_id)
    changed = signatures.change_signature(
        db,
        user.id,
        account_id,
        signature_id,
        name=body.name,
        html=body.html,
        default=body.default,
    )
    _log_signature(user.id, account_id, "changed")
    return _signature(changed)


@accounts_router.delete("/{account_id}/signatures/{signature_id}", status_code=204)
def remove_signature(
    account_id: AccountId,
    signature_id: SignatureId,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> None:
    """``signature_not_found`` (404). A default one leaves its identity without a default."""
    service.require_account(ctx, user.id, account_id)
    signatures.remove_signature(db, user.id, account_id, signature_id)
    _log_signature(user.id, account_id, "removed")


def _signature(kept: signatures.KeptSignature) -> Signature:
    return Signature(
        id=kept.id,
        name=kept.name,
        html=kept.signature.html,
        text=kept.signature.text,
        default=kept.default,
    )


def _log_signature(user_id: int, account_id: int, outcome: str) -> None:
    logger.info(
        "signature_changed",
        extra={
            "event": "signature_changed",
            "user_id": user_id,
            "account_id": account_id,
            "outcome": outcome,
        },
    )


@accounts_router.get("/{account_id}/vacation")
def account_vacation(
    account_id: AccountId, ctx: Context, db: DbSession, user: CurrentUser
) -> VacationReply:
    """The account's vacation reply."""
    service.require_account(ctx, user.id, account_id)
    settings = vacation.vacation_of(db, user.id, account_id)
    return _vacation_reply(
        settings,
        vacation.today_of(db, user.id),
        indexed=vacation.inbox_indexed(db, user.id, account_id),
    )


@accounts_router.put("/{account_id}/vacation")
def change_vacation(
    account_id: AccountId,
    body: VacationChange,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> VacationReply:
    """Keep the account's vacation reply, its HTML sanitised. ``invalid_vacation`` (400) for an
    identity that is none of the account's, a last day before the first, or one switched on
    without a subject or a text."""
    account = service.require_account(ctx, user.id, account_id)
    settings = vacation.set_vacation(
        db,
        user.id,
        account,
        vacation.VacationSettings(
            enabled=body.enabled,
            starts_on=body.starts_on,
            ends_on=body.ends_on,
            subject=body.subject,
            html=body.html,
            identity=body.identity,
        ),
    )
    logger.info(
        "vacation_changed",
        extra={
            "event": "vacation_changed",
            "user_id": user.id,
            "account_id": account_id,
            "enabled": settings.enabled,
        },
    )
    return _vacation_reply(
        settings,
        vacation.today_of(db, user.id),
        indexed=vacation.inbox_indexed(db, user.id, account_id),
    )


def _log_test(user_id: int, account_id: int, outcome: str) -> None:
    logger.info(
        "account_tested",
        extra={
            "event": "account_tested",
            "user_id": user_id,
            "account_id": account_id,
            "outcome": outcome,
        },
    )
