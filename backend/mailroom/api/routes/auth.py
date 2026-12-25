"""Sign users in and out."""

from __future__ import annotations

import logging
from typing import Annotated, cast

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from mailroom.api.deps import (
    CurrentSession,
    CurrentUser,
    DbSession,
    SessionCookie,
    require_password_sign_in,
)
from mailroom.auth.appearance import Appearance, AppearanceChange, appearance_of
from mailroom.auth.password import MAX_PASSWORD_LENGTH, password_matches
from mailroom.auth.sessions import (
    SESSION_COOKIE_NAME,
    create_session,
    end_session,
    session_cookie_attributes,
    session_ttl,
    session_user,
    set_session_time_zone,
)
from mailroom.auth.sign_in_client import sign_in_client
from mailroom.auth.throttle import LoginThrottle, client_key
from mailroom.auth.users import (
    BUILT_IN_VIEWS,
    INDEX_MAX_AGE_DAYS,
    MAX_NOTIFICATION_ACTIONS,
    UNDO_SEND_SECONDS,
    BuiltInView,
    ImagesOnArrival,
    NotificationAction,
    set_appearance,
    set_conversations,
    set_image_proxy,
    set_images_on_arrival,
    set_inbox_subfolders,
    set_index_max_age,
    set_learning,
    set_mark_read_subfolders,
    set_notification_actions,
    set_shown_views,
    set_time_zone,
    set_undo_send,
    shown_views,
    user_by_username,
)
from mailroom.config.features import Feature, Features
from mailroom.config.instance_settings import stored_settings
from mailroom.models import User
from mailroom.suggestions.signals import forget as forget_learned
from mailroom_core.config import TimeZone

logger = logging.getLogger(__name__)

auth_router = APIRouter(prefix="/auth")


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class UserOut(BaseModel):
    username: str
    is_admin: bool
    time_zone: str | None
    """The home zone, an IANA name: of what runs without the user. Null until set, then UTC."""
    mark_read_subfolders: bool
    """What "mark all as read" on a folder with subfolders does first: true, them too."""
    index_max_age_days: int | None
    """The user's own age limit of the mail index, in days; null for none (the instance's cap
    still applies)."""
    conversations: bool
    """Whether the web's message lists are grouped by conversation."""
    inbox_subfolders: bool
    """Whether the web's *All inboxes* takes in INBOX's subfolders."""
    image_proxy: bool
    """Whether the remote images the user shows load through Mailroom's image proxy; false:
    straight from their servers."""
    images_on_arrival: ImagesOnArrival
    """Whose remote images are fetched as mail arrives, while ``image_proxy`` is on."""
    shown_views: list[str]
    """The built-in views the web's sidebar shows, in its order (``BUILT_IN_VIEWS``)."""
    undo_send_seconds: int
    """How long the web's Send holds a message for an Undo; 0 sends at once."""
    notification_actions: list[str]
    """The buttons a new-mail notification offers, in order (``archive``, ``read``, ``handled``,
    ``star``, ``trash``)."""
    appearance: Appearance
    """How the web looks, on every device: every choice, a default where the user made none."""
    learn_from_triage: bool
    """Whether the user's own triage is noted for filter suggestions."""
    learn_from_agents: bool
    """Whether an agent's triage is too."""
    has_password: bool
    """False for one who signed up through the identity provider, until an admin sets one."""

    @classmethod
    def of(cls, user: User) -> UserOut:
        return cls(
            username=user.username,
            is_admin=user.is_admin,
            time_zone=user.time_zone,
            mark_read_subfolders=user.mark_read_subfolders,
            index_max_age_days=user.index_max_age_days,
            conversations=user.conversations,
            inbox_subfolders=user.inbox_subfolders,
            image_proxy=user.image_proxy,
            images_on_arrival=cast("ImagesOnArrival", user.images_on_arrival),
            shown_views=shown_views(user),
            undo_send_seconds=user.undo_send_seconds,
            notification_actions=list(user.notification_actions),
            appearance=appearance_of(user.appearance),
            learn_from_triage=user.learn_from_triage,
            learn_from_agents=user.learn_from_agents,
            has_password=user.password_hash is not None,
        )


class TimeZoneChange(BaseModel):
    time_zone: TimeZone | None


class DeviceTimeZoneChange(BaseModel):
    time_zone: TimeZone


class DeviceTimeZoneOut(BaseModel):
    changed: bool
    """The session had another zone or none: what was read before is not in this one."""


class MarkReadSubfoldersChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mark_read_subfolders: StrictBool


class ConversationsChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    conversations: StrictBool


class InboxSubfoldersChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inbox_subfolders: StrictBool


class ImageProxyChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    image_proxy: StrictBool


class ImagesOnArrivalChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    images_on_arrival: ImagesOnArrival


class LearningChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learn_from_triage: StrictBool
    learn_from_agents: StrictBool


class ShownViewsChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    shown_views: Annotated[list[BuiltInView], Field(max_length=len(BUILT_IN_VIEWS))]


class IndexMaxAgeChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index_max_age_days: Annotated[StrictInt, Field(ge=1, le=INDEX_MAX_AGE_DAYS)] | None


class UndoSendChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    undo_send_seconds: Annotated[StrictInt, Field(ge=0, le=UNDO_SEND_SECONDS)]


class NotificationActionsChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    notification_actions: Annotated[
        list[NotificationAction], Field(max_length=MAX_NOTIFICATION_ACTIONS)
    ]


class MeResponse(BaseModel):
    user: UserOut | None
    features: list[Feature]
    """What the instance runs (``MAILROOM_FEATURES``), signed in or not."""


@auth_router.post("/login", dependencies=[Depends(require_password_sign_in)])
def login(body: LoginRequest, request: Request, response: Response, db: DbSession) -> UserOut:
    throttle: LoginThrottle = request.app.state.login_throttle
    client = client_key(request)
    wait = throttle.begin_attempt(client)
    if wait > 0:
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts",
            headers={"Retry-After": str(wait)},
        )
    user = user_by_username(db, body.username)
    if not password_matches(user.password_hash if user else None, body.password) or user is None:
        logger.warning("login_failed", extra={"event": "login_failed"})
        raise HTTPException(status_code=401, detail="Wrong username or password")
    throttle.record_success(client)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=create_session(db, user, sign_in_client(request, stored_settings(db).session_ip)),
        max_age=int(session_ttl().total_seconds()),
        **session_cookie_attributes(),
    )
    logger.info("login_succeeded", extra={"event": "login_succeeded", "user_id": user.id})
    return UserOut.of(user)


@auth_router.get("/me")
def me(request: Request, db: DbSession, session_cookie: SessionCookie = None) -> MeResponse:
    """Who this browser is signed in as; ``user`` is null rather than a 401, so the sign-in
    screen loads without a failed request."""
    user = session_user(db, session_cookie)
    features: Features = request.app.state.features
    return MeResponse(user=UserOut.of(user) if user else None, features=features.names)


@auth_router.put("/me/time-zone")
def change_time_zone(body: TimeZoneChange, db: DbSession, user: CurrentUser) -> UserOut:
    """The user's home zone; any letter case, kept canonical (``europe/rome``
    is ``Europe/Rome``). An unknown zone is a 422; null unsets it."""
    set_time_zone(db, user, body.time_zone)
    logger.info("time_zone_changed", extra={"event": "time_zone_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.put("/me/device-time-zone")
def change_device_time_zone(
    body: DeviceTimeZoneChange, db: DbSession, session: CurrentSession
) -> DeviceTimeZoneOut:
    """The zone this browser is in, for its session: the days of its searches and the dates
    written for it are that zone's, and agents fall back to that of the device that said its own
    last. A 422 as ``change_time_zone``'s."""
    changed = session.time_zone != body.time_zone
    set_session_time_zone(db, session, body.time_zone)
    return DeviceTimeZoneOut(changed=changed)


@auth_router.put("/me/mark-read-subfolders")
def change_mark_read_subfolders(
    body: MarkReadSubfoldersChange, db: DbSession, user: CurrentUser
) -> UserOut:
    """Whether the web's "mark all as read" on a folder with subfolders marks them too by
    default (the other choice stays in the folder's menu). The answer is the user."""
    set_mark_read_subfolders(db, user, body.mark_read_subfolders)
    logger.info(
        "mark_read_subfolders_changed",
        extra={"event": "mark_read_subfolders_changed", "user_id": user.id},
    )
    return UserOut.of(user)


@auth_router.put("/me/conversations")
def change_conversations(body: ConversationsChange, db: DbSession, user: CurrentUser) -> UserOut:
    """Whether the web groups the user's message lists by conversation. The answer is the
    user."""
    set_conversations(db, user, body.conversations)
    logger.info(
        "conversations_changed", extra={"event": "conversations_changed", "user_id": user.id}
    )
    return UserOut.of(user)


@auth_router.put("/me/inbox-subfolders")
def change_inbox_subfolders(
    body: InboxSubfoldersChange, db: DbSession, user: CurrentUser
) -> UserOut:
    """Whether the web's *All inboxes* takes in INBOX's subfolders. The answer is the user."""
    set_inbox_subfolders(db, user, body.inbox_subfolders)
    logger.info(
        "inbox_subfolders_changed", extra={"event": "inbox_subfolders_changed", "user_id": user.id}
    )
    return UserOut.of(user)


@auth_router.put("/me/image-proxy")
def change_image_proxy(body: ImageProxyChange, db: DbSession, user: CurrentUser) -> UserOut:
    """Whether the remote images the user shows load through the image proxy, or straight from
    their servers, which then see the reader's address. The answer is the user."""
    set_image_proxy(db, user, body.image_proxy)
    logger.info("image_proxy_changed", extra={"event": "image_proxy_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.put("/me/images-on-arrival")
def change_images_on_arrival(
    body: ImagesOnArrivalChange, db: DbSession, user: CurrentUser
) -> UserOut:
    """Whose remote images are fetched as mail arrives, before the user opens it. The answer is
    the user."""
    set_images_on_arrival(db, user, body.images_on_arrival)
    logger.info(
        "images_on_arrival_changed",
        extra={"event": "images_on_arrival_changed", "user_id": user.id},
    )
    return UserOut.of(user)


@auth_router.put("/me/learning")
def change_learning(body: LearningChange, db: DbSession, user: CurrentUser) -> UserOut:
    """Whether the user's triage, and their agents', is noted for filter suggestions. The answer
    is the user."""
    set_learning(db, user, body.learn_from_triage, from_agents=body.learn_from_agents)
    logger.info("learning_changed", extra={"event": "learning_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.delete("/me/learning", status_code=204)
def forget_learning(db: DbSession, user: CurrentUser) -> None:
    """*Forget what was learned*: the user's triage signals and open suggestions go; their
    dismissals stay."""
    forget_learned(db, user.id)
    logger.info("learning_forgotten", extra={"event": "learning_forgotten", "user_id": user.id})


@auth_router.put("/me/shown-views")
def change_shown_views(body: ShownViewsChange, db: DbSession, user: CurrentUser) -> UserOut:
    """Which built-in views (*All inboxes*, *All sent*...) the web's sidebar shows. The answer
    is the user."""
    set_shown_views(db, user, body.shown_views)
    logger.info("shown_views_changed", extra={"event": "shown_views_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.put("/me/index-max-age")
def change_index_max_age(body: IndexMaxAgeChange, db: DbSession, user: CurrentUser) -> UserOut:
    """How far back the mail index keeps the user's mail, in days (null: no limit of their own);
    ``MAILROOM_INDEX_MAX_AGE_DAYS`` caps it. The answer is the user."""
    set_index_max_age(db, user, body.index_max_age_days)
    logger.info(
        "index_max_age_changed", extra={"event": "index_max_age_changed", "user_id": user.id}
    )
    return UserOut.of(user)


@auth_router.put("/me/undo-send")
def change_undo_send(body: UndoSendChange, db: DbSession, user: CurrentUser) -> UserOut:
    """How long the web's Send holds a message for an Undo, 0 (sends at once) to 30 seconds.
    The answer is the user."""
    set_undo_send(db, user, body.undo_send_seconds)
    logger.info("undo_send_changed", extra={"event": "undo_send_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.put("/me/notification-actions")
def change_notification_actions(
    body: NotificationActionsChange, db: DbSession, user: CurrentUser
) -> UserOut:
    """The buttons a new-mail notification offers, in order, two at most (none: no buttons); a
    button named twice counts once. The answer is the user."""
    set_notification_actions(db, user, body.notification_actions)
    logger.info(
        "notification_actions_changed",
        extra={"event": "notification_actions_changed", "user_id": user.id},
    )
    return UserOut.of(user)


@auth_router.put("/me/appearance")
def change_appearance(body: AppearanceChange, db: DbSession, user: CurrentUser) -> UserOut:
    """Some of the choices of how the web looks (at least one; null leaves one as it is), kept
    over the others the user made. An unknown choice or option is a 422. The answer is the
    user."""
    set_appearance(db, user, body)
    logger.info("appearance_changed", extra={"event": "appearance_changed", "user_id": user.id})
    return UserOut.of(user)


@auth_router.post("/logout", status_code=204)
def logout(response: Response, db: DbSession, session_cookie: SessionCookie = None) -> None:
    """Idempotent and open, so a tab whose session has already expired can still sign out."""
    if session_cookie:
        end_session(db, session_cookie)
    response.delete_cookie(key=SESSION_COOKIE_NAME, **session_cookie_attributes())
    logger.info("logout", extra={"event": "logout"})
