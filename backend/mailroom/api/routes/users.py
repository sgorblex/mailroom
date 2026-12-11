"""Admins manage users; every user changes their own password."""

from __future__ import annotations

import logging
from collections import Counter
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field

from mailroom.accounts.app_data import forget_user_accounts
from mailroom.accounts.store import core_user_id, every_account
from mailroom.api.deps import (
    ConfiguredSso,
    Context,
    CurrentAdmin,
    CurrentUser,
    DbSession,
    SessionCookie,
    require_admin,
    require_password_sign_in,
)
from mailroom.api.refusals import refused
from mailroom.auth.password import MAX_PASSWORD_LENGTH, password_matches
from mailroom.auth.password_sign_in import password_sign_in
from mailroom.auth.sso import users_signing_in_with
from mailroom.auth.throttle import LoginThrottle, client_key
from mailroom.auth.users import (
    UserError,
    blocked_sign_ins,
    create_user,
    list_users,
    remove_user,
    reset_password,
    set_admin,
    set_password,
    sign_out_user,
    unblock_sign_in,
    user_by_id,
)
from mailroom.models import User
from mailroom_core.store import SettingsBusy

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.auth.sso import Sso

logger = logging.getLogger(__name__)

users_router = APIRouter(prefix="/users", dependencies=[Depends(require_admin)])
own_password_router = APIRouter(prefix="/auth")


SignInWay = Literal["password", "external"]


class ListedUser(BaseModel):
    id: int
    username: str
    is_admin: bool
    created_at: datetime
    last_seen_at: datetime | None
    """When a browser of theirs last reached Mailroom; None: never, as far as is known."""
    sign_in: list[SignInWay]
    """How they can sign in now: with a password while passwords work, through the identity
    provider once linked to it."""
    accounts: int
    """How many mail accounts they have."""


class AdminChange(BaseModel):
    is_admin: bool


class NewUser(BaseModel):
    username: str = Field(max_length=64)
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    is_admin: bool = False


class NewPassword(BaseModel):
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    revoke_access: bool = False
    """Whether their API tokens and connected apps are revoked too."""


class SignOut(BaseModel):
    revoke_access: bool = False


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    revoke_access: bool = False


# A BIGINT, so a larger id is a 422 rather than a database error.
UserId = Annotated[int, Path(ge=1, le=2**63 - 1)]
BlockedSignInId = Annotated[int, Path(ge=1, le=2**63 - 1)]


def _refused(error: UserError) -> HTTPException:
    """``detail`` carries a ``code`` so the web app can word it in the reader's language."""
    return HTTPException(status_code=400, detail={"code": error.code, "message": str(error)})


def _target(db: DbSession, user_id: int) -> User:
    user = user_by_id(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="No such user")
    return user


def _listed(db: Session, sso: Sso | None, users: Sequence[User]) -> list[ListedUser]:
    passwords = password_sign_in(db, sso)
    linked = frozenset[int]() if sso is None else users_signing_in_with(db, sso)
    accounts = Counter(account.user_id for account in every_account(db))

    def ways(user: User) -> list[SignInWay]:
        external: list[SignInWay] = ["external"] if user.id in linked else []
        has_password = passwords and user.password_hash is not None
        return ["password", *external] if has_password else external

    return [
        ListedUser(
            id=user.id,
            username=user.username,
            is_admin=user.is_admin,
            created_at=user.created_at,
            last_seen_at=user.last_seen_at,
            sign_in=ways(user),
            accounts=accounts[core_user_id(user.id)],
        )
        for user in users
    ]


@users_router.get("")
def users(db: DbSession, sso: ConfiguredSso) -> list[ListedUser]:
    return _listed(db, sso, list_users(db))


@users_router.post("", status_code=201)
def add_user(body: NewUser, db: DbSession, admin: CurrentAdmin, sso: ConfiguredSso) -> ListedUser:
    try:
        user = create_user(db, body.username, body.password, is_admin=body.is_admin)
    except UserError as exc:
        raise _refused(exc) from None
    logger.info(
        "user_created",
        extra={"event": "user_created", "user_id": admin.id, "target_user_id": user.id},
    )
    return _listed(db, sso, [user])[0]


class BlockedSignInOut(BaseModel):
    id: int
    username: str
    """The removed user's."""
    blocked_at: datetime


@users_router.get("/blocked-sign-ins")
def blocked(db: DbSession) -> list[BlockedSignInOut]:
    """The identity provider's sign-ins of removed users, which sign nobody up."""
    return [
        BlockedSignInOut(id=each.id, username=each.username, blocked_at=each.blocked_at)
        for each in blocked_sign_ins(db)
    ]


@users_router.delete("/blocked-sign-ins/{blocked_id}", status_code=204)
def let_in(blocked_id: BlockedSignInId, db: DbSession, admin: CurrentAdmin) -> None:
    if not unblock_sign_in(db, blocked_id):
        raise HTTPException(status_code=404, detail="No such blocked sign-in")
    logger.info("sign_in_unblocked", extra={"event": "sign_in_unblocked", "user_id": admin.id})


@users_router.put("/{user_id}/admin", status_code=204)
def change_admin(user_id: UserId, body: AdminChange, db: DbSession, admin: CurrentAdmin) -> None:
    user = _target(db, user_id)
    try:
        changed = set_admin(db, user, body.is_admin, by=admin)
    except UserError as exc:
        raise _refused(exc) from None
    if changed:
        logger.info(
            "user_admin_changed",
            extra={
                "event": "user_admin_changed",
                "user_id": admin.id,
                "target_user_id": user_id,
                "outcome": "on" if body.is_admin else "off",
            },
        )


@users_router.delete("/{user_id}", status_code=204)
def delete_user(user_id: UserId, db: DbSession, ctx: Context, admin: CurrentAdmin) -> None:
    """Their mail accounts go in the same transaction: mailroom-core's rows (settings, stored
    passwords, send log) and the app's."""
    user = _target(db, user_id)
    try:
        remove_user(db, user, by=admin, before_delete=forget_user_accounts)
    except UserError as exc:
        raise _refused(exc) from None
    except SettingsBusy:
        msg = "Their accounts are being saved: try again."
        raise refused(503, "user_accounts_busy", msg) from None
    ctx.drop_mail_connections(user_id)
    logger.info(
        "user_removed",
        extra={"event": "user_removed", "user_id": admin.id, "target_user_id": user_id},
    )


@users_router.post(
    "/{user_id}/password", status_code=204, dependencies=[Depends(require_password_sign_in)]
)
def reset_user_password(
    user_id: UserId, body: NewPassword, db: DbSession, admin: CurrentAdmin
) -> None:
    user = _target(db, user_id)
    try:
        reset_password(db, user, body.password, by=admin, revoke_access=body.revoke_access)
    except UserError as exc:
        raise _refused(exc) from None
    logger.info(
        "password_reset",
        extra={"event": "password_reset", "user_id": admin.id, "target_user_id": user_id},
    )


@users_router.post("/{user_id}/sign-out", status_code=204)
def end_sessions_of_user(
    user_id: UserId, body: SignOut, db: DbSession, admin: CurrentAdmin
) -> None:
    """Unlike a password reset, works while passwords are off."""
    user = _target(db, user_id)
    try:
        sign_out_user(db, user, by=admin, revoke_access=body.revoke_access)
    except UserError as exc:
        raise _refused(exc) from None
    logger.info(
        "user_signed_out",
        extra={"event": "user_signed_out", "user_id": admin.id, "target_user_id": user_id},
    )


@own_password_router.post(
    "/password", status_code=204, dependencies=[Depends(require_password_sign_in)]
)
def change_own_password(
    body: PasswordChange,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    session_cookie: SessionCookie = None,
) -> None:
    """Throttled like sign-in, so a borrowed session cannot guess the password; keeps this
    session and ends the others."""
    throttle: LoginThrottle = request.app.state.login_throttle
    client = client_key(request)
    wait = throttle.begin_attempt(client)
    if wait > 0:
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts",
            headers={"Retry-After": str(wait)},
        )
    if not password_matches(user.password_hash, body.current_password):
        logger.warning(
            "password_change_failed",
            extra={"event": "password_change_failed", "user_id": user.id},
        )
        raise _refused(UserError("Wrong password", "wrong_password"))
    throttle.record_success(client)
    try:
        set_password(
            db,
            user,
            body.new_password,
            keep_session=session_cookie,
            revoke_access=body.revoke_access,
        )
    except UserError as exc:
        raise _refused(exc) from None
    logger.info("password_changed", extra={"event": "password_changed", "user_id": user.id})
