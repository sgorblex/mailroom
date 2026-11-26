"""The user's devices: the browser subscriptions their new-mail notifications are pushed to, each
made from a signed-in session and gone with it (signing out, an admin's sign-out everywhere, the
user's removal). A device whose session expired stays until the session is swept, but nothing is
sent to it.

One browser has one subscription for Mailroom, so a session keeps one device: subscribing again
with a new endpoint replaces its earlier one, keeping its name and choices, as does a subscription
its push service renewed (the service worker names the endpoint it replaces). An endpoint another
user subscribed (the same browser, signed in as someone else now) becomes this user's, afresh."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final, Literal

import httpx
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from mailroom.errors import Refusal
from mailroom.models import PushKey, PushSubscription, User, UserSession

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.push.endpoints import BrowserKeys

logger = logging.getLogger(__name__)

MAX_DEVICES: Final = 20
"""A user's devices at most; one more is refused (``too_many_push_devices``)."""
MAX_LABEL: Final = 64

type PushService = Literal["google", "mozilla", "apple", "microsoft", "other"]

_SERVICES: Final[tuple[tuple[str, PushService], ...]] = (
    ("fcm.googleapis.com", "google"),
    ("jmt17.google.com", "google"),
    ("android.googleapis.com", "google"),
    (".push.services.mozilla.com", "mozilla"),
    (".push.apple.com", "apple"),
    (".notify.windows.com", "microsoft"),
)


@dataclass(frozen=True, slots=True)
class Device:
    subscription: PushSubscription
    signed_in: bool
    """Its session is live: an expired one's device gets nothing until that browser signs in
    and subscribes again."""

    @property
    def service(self) -> PushService:
        return push_service(self.subscription.endpoint)


def push_service(endpoint: str) -> PushService:
    """Whose push service ``endpoint`` is at, to name it: never the endpoint itself."""
    host = httpx.URL(endpoint).host
    for suffix, service in _SERVICES:
        if host == suffix or (suffix.startswith(".") and host.endswith(suffix)):
            return service
    return "other"


class SessionEnded(Exception):  # noqa: N818 -- an outcome, answered 401
    """The session subscribing ended while it did (signed out elsewhere, an admin's sign-out
    everywhere)."""


@dataclass(frozen=True, slots=True)
class Choices:
    """What the browser asks its device to be; None: as it was (or the default)."""

    label: str | None = None
    hide_content: bool | None = None


_ENDPOINT_TAKEN: Final = "uq_push_subscription_endpoint"


def subscribe(
    db: Session,
    session: UserSession,
    endpoint: str,
    keys: BrowserKeys,
    *,
    server_key: bytes | None = None,
    replaces: str | None = None,
    choices: Choices = Choices(),  # noqa: B008 -- frozen
) -> PushSubscription:
    """Keep the session's browser subscription (``endpoint`` already checked) as its user's
    device, and commit. ``server_key``: the instance's public key the browser subscribed with,
    which must be the current one (409 ``push_key_changed`` otherwise: the key was replaced since).
    ``replaces``: the endpoint the browser held before, whose device this one takes the place of
    with its name and choices when it is the user's (404 ``push_device_not_found`` when it is
    another user's). Refuses ``conflict`` ``too_many_push_devices`` past ``MAX_DEVICES``, and
    ``push_device_busy`` when another request keeps taking the endpoint; raises ``SessionEnded``."""
    session_id, user_id = session.id, session.user_id
    for attempt in (1, 2):
        try:
            return _subscribe(
                db, session_id, user_id, endpoint, keys, server_key, replaces, choices
            )
        except IntegrityError as error:
            # Another user's request inserted the same endpoint between our look and our insert,
            # or the session ended meanwhile. The database's text names the endpoint: not chained.
            taken = _constraint(error) == _ENDPOINT_TAKEN
            db.rollback()
            if not _session_alive(db, session_id):
                raise SessionEnded from None
            if attempt == 2 or not taken:
                msg = "This browser's subscription is being changed by another request; try again."
                raise Refusal("conflict", "push_device_busy", msg) from None
    raise AssertionError  # pragma: no cover


def _constraint(error: IntegrityError) -> str | None:
    diag = getattr(error.orig, "diag", None)
    name = getattr(diag, "constraint_name", None)
    return name if isinstance(name, str) else None


def _session_alive(db: Session, session_id: int) -> bool:
    return db.scalar(select(UserSession.id).where(UserSession.id == session_id)) is not None


def _subscribe(
    db: Session,
    session_id: int,
    user_id: int,
    endpoint: str,
    keys: BrowserKeys,
    server_key: bytes | None,
    replaces: str | None,
    choices: Choices,
) -> PushSubscription:
    # One user's subscribes one at a time, so that two cannot both pass the count.
    db.execute(select(User.id).where(User.id == user_id).with_for_update())
    # The key cannot be replaced (``keys.replace_unusable_key``) until this commits.
    current_key = db.scalar(select(PushKey.public_key).with_for_update(read=True))
    if server_key is not None and server_key != current_key:
        db.rollback()
        msg = "The instance's push key changed: subscribe this browser again."
        raise Refusal("conflict", "push_key_changed", msg)
    # Ended while this ran: nothing to keep. Held, so that it does not end before this commits.
    session = db.scalar(
        select(UserSession).where(UserSession.id == session_id).with_for_update(read=True)
    )
    if session is None:
        db.rollback()
        raise SessionEnded
    same = db.scalar(
        select(PushSubscription).where(PushSubscription.endpoint == endpoint).with_for_update()
    )
    replaced = _replaced(db, user_id, endpoint, replaces)
    earlier = list(
        db.scalars(
            select(PushSubscription)
            .where(PushSubscription.session_id == session_id, PushSubscription.endpoint != endpoint)
            .order_by(PushSubscription.id.desc())
        )
    )
    moved = same is not None and same.user_id != user_id
    if same is not None and moved:
        db.delete(same)
        same = None
    kept = same or replaced or next(iter(earlier), None)
    gone = [*earlier, *([replaced] if replaced is not None and replaced not in earlier else [])]
    for row in gone:
        db.delete(row)
    db.flush()
    now = datetime.now(UTC)
    if same is None:
        count = db.scalar(
            select(func.count())
            .select_from(PushSubscription)
            .where(PushSubscription.user_id == user_id)
        )
        if (count or 0) >= MAX_DEVICES:
            db.rollback()
            msg = f"At most {MAX_DEVICES} devices get push notifications: remove one first."
            raise Refusal("conflict", "too_many_push_devices", msg)
        same = PushSubscription(
            user_id=user_id,
            session_id=session_id,
            endpoint=endpoint,
            p256dh=keys.p256dh,
            auth=keys.auth,
            label=choices.label or (kept.label if kept is not None else session.device),
            hide_content=(
                choices.hide_content
                if choices.hide_content is not None
                else kept is not None and kept.hide_content
            ),
            created_at=now,
        )
        db.add(same)
    else:
        same.session_id = session_id
        same.p256dh, same.auth = keys.p256dh, keys.auth
        if choices.label:
            same.label = choices.label
        if choices.hide_content is not None:
            same.hide_content = choices.hide_content
        same.last_error = same.last_error_at = None
    db.commit()
    logger.info(
        "push_device_added",
        extra={
            "event": "push_device_added",
            "user_id": user_id,
            "device_id": same.id,
            "replaced": len(gone),
            "moved": moved,
        },
    )
    return same


def _replaced(
    db: Session, user_id: int, endpoint: str, replaces: str | None
) -> PushSubscription | None:
    """The user's device the browser held before (its push service renewed the subscription);
    None when there is none any more."""
    if replaces is None or replaces == endpoint:
        return None
    row = db.scalar(
        select(PushSubscription).where(PushSubscription.endpoint == replaces).with_for_update()
    )
    if row is not None and row.user_id != user_id:
        db.rollback()
        raise Refusal("not_found", "push_device_not_found", "No such device", coded=True)
    return row


def has_live_device(db: Session, user_id: int) -> bool:
    """Whether a device of the user's would get a push now: its session is live."""
    query = (
        select(PushSubscription.id)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(PushSubscription.user_id == user_id, UserSession.expires_at > datetime.now(UTC))
        .limit(1)
    )
    return db.scalar(query) is not None


def user_devices(db: Session, user_id: int) -> list[Device]:
    """The user's devices, the newest first."""
    now = datetime.now(UTC)
    found = db.execute(
        select(PushSubscription, UserSession.expires_at > now)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(PushSubscription.user_id == user_id)
        .order_by(PushSubscription.created_at.desc(), PushSubscription.id.desc())
        .execution_options(populate_existing=True)
    ).all()
    return [Device(subscription, bool(live)) for subscription, live in found]


def user_device(db: Session, user_id: int, device_id: int) -> Device:
    for device in user_devices(db, user_id):
        if device.subscription.id == device_id:
            return device
    raise Refusal("not_found", "push_device_not_found", "No such device")


def change_device(
    db: Session,
    user_id: int,
    device_id: int,
    *,
    label: str | None = None,
    clear_label: bool = False,
    hide_content: bool | None = None,
) -> Device:
    """Rename it (``clear_label``: no name) or change what its notifications show; commits."""
    device = user_device(db, user_id, device_id)
    if label is not None or clear_label:
        device.subscription.label = label
    if hide_content is not None:
        device.subscription.hide_content = hide_content
    db.commit()
    logger.info(
        "push_device_changed",
        extra={"event": "push_device_changed", "user_id": user_id, "device_id": device_id},
    )
    return device


def remove_device(db: Session, user_id: int, device_id: int) -> None:
    """Forget it: nothing is pushed to it any more. The browser's own subscription is the web's
    to end."""
    device = user_device(db, user_id, device_id)
    db.delete(device.subscription)
    db.commit()
    logger.info(
        "push_device_removed",
        extra={"event": "push_device_removed", "user_id": user_id, "device_id": device_id},
    )
