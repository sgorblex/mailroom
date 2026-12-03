"""Web Push for the signed-in user's browsers (``mailroom.push``): the instance's public key, and
the devices, subscribed, listed, renamed, removed and sent a test. With the session cookie only: a
device is a session's browser, and no API token reaches these routes (none is
``open_to_tokens``)."""

from __future__ import annotations

import base64
from datetime import UTC, datetime
from typing import Annotated, Final, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from pydantic import BaseModel, StringConstraints

from mailroom.api.deps import CurrentSession, CurrentUser, DbSession
from mailroom.api.refusals import refused
from mailroom.auth.throttle import RateLimit
from mailroom.errors import SECRETS_KEY_MISSING, Refusal
from mailroom.models import UserSession
from mailroom.push.devices import (
    MAX_LABEL,
    Choices,
    Device,
    PushService,
    SessionEnded,
    change_device,
    remove_device,
    subscribe,
    user_device,
    user_devices,
)
from mailroom.push.endpoints import (
    MAX_ENDPOINT,
    application_server_key,
    browser_keys,
    checked_endpoint,
)
from mailroom.push.keys import vapid_key
from mailroom.push.messages import TEST_PUSH
from mailroom.push.sealed_key import PushSubkey
from mailroom_core.config import MAX_SAFE_INTEGER

MAX_BODY: Final = 8 * 1024
"""A subscription is well under 3 KiB."""
TESTS_PER_MINUTE: Final = 5
"""A user's test pushes at most, in any minute."""


def push_test_limit() -> RateLimit:
    return RateLimit(TESTS_PER_MINUTE, 60.0)


def _small_body(request: Request) -> None:
    declared = request.headers.get("content-length", "").strip()
    if declared.isdecimal() and int(declared) > MAX_BODY:
        raise refused(413, "too_large", f"At most {MAX_BODY} bytes.")


push_router = APIRouter(prefix="/me/push", dependencies=[Depends(_small_body)])

DeviceId = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_LABEL)]


def _subkey(request: Request) -> PushSubkey | None:
    subkey: PushSubkey | None = getattr(request.app.state, "push_subkey", None)
    return subkey


class PushStatusOut(BaseModel):
    available: bool
    reason: Literal["secrets_key_missing"] | None
    """Why push is off on this instance; null while it is on."""
    public_key: str | None
    """The VAPID public key, base64url without padding: ``applicationServerKey``."""


class BrowserKeysIn(BaseModel):
    p256dh: Annotated[str, StringConstraints(max_length=128)]
    auth: Annotated[str, StringConstraints(max_length=64)]


class SubscriptionIn(BaseModel):
    """What ``PushSubscription.toJSON()`` gives (``expirationTime`` ignored), the key it was made
    with, and the device's choices."""

    endpoint: Annotated[str, StringConstraints(max_length=MAX_ENDPOINT)]
    keys: BrowserKeysIn
    application_server_key: Annotated[str, StringConstraints(max_length=128)] | None = None
    """The instance's public key the browser subscribed with (base64url): 409
    ``push_key_changed`` when it is no longer the instance's. Null: not checked."""
    replaces: Annotated[str, StringConstraints(max_length=MAX_ENDPOINT)] | None = None
    """The endpoint this browser held before its push service renewed the subscription: that
    device, when it is still the user's, is replaced, its name and choices kept."""
    label: Label | None = None
    """Null: the name this browser's device had, or the session's browser and system."""
    hide_content: bool | None = None
    """Null: as this browser's device had it, or off."""


class DeviceChange(BaseModel):
    label: Label | None = None
    """Null: no name."""
    hide_content: bool | None = None


class DeviceOut(BaseModel):
    id: int
    label: str | None
    current: bool
    """This browser's."""
    signed_in: bool
    """Its session is live; nothing is pushed to one that is not."""
    service: PushService
    """Whose push service delivers to it."""
    hide_content: bool
    created_at: datetime
    last_ok_at: datetime | None
    last_error: str | None
    last_error_at: datetime | None

    @classmethod
    def of(cls, device: Device, session: UserSession) -> DeviceOut:
        row = device.subscription
        return cls(
            id=row.id,
            label=row.label,
            current=row.session_id == session.id,
            signed_in=device.signed_in,
            service=device.service,
            hide_content=row.hide_content,
            created_at=row.created_at,
            last_ok_at=row.last_ok_at,
            last_error=row.last_error,
            last_error_at=row.last_error_at,
        )


@push_router.get("")
def push_status(request: Request, db: DbSession, _session: CurrentSession) -> PushStatusOut:
    """Whether the instance pushes, and the key a browser subscribes with; made the first time,
    and made again when it no longer opens (``mailroom.push.keys``)."""
    try:
        key = vapid_key(db, _subkey(request))
    except Refusal as refusal:
        if refusal.code != SECRETS_KEY_MISSING:
            raise
        return PushStatusOut(available=False, reason="secrets_key_missing", public_key=None)
    public = base64.urlsafe_b64encode(key.public_key).rstrip(b"=").decode()
    return PushStatusOut(available=True, reason=None, public_key=public)


@push_router.get("/devices")
def list_devices(
    response: Response, db: DbSession, user: CurrentUser, session: CurrentSession
) -> list[DeviceOut]:
    """The user's devices, this browser's first, then the newest."""
    response.headers["Cache-Control"] = "private, no-store"
    listed = [DeviceOut.of(device, session) for device in user_devices(db, user.id)]
    return sorted(listed, key=lambda device: not device.current)


@push_router.post("/devices", status_code=201)
def add_device(
    request: Request, body: SubscriptionIn, db: DbSession, session: CurrentSession
) -> DeviceOut:
    """This browser's subscription kept as a device of the user's (again, when it is one): 400
    ``push_endpoint_invalid``, ``push_service_unknown``, ``push_endpoint_private`` or
    ``push_keys_invalid``; 404 ``push_device_not_found`` for a ``replaces`` of another user's;
    409 ``push_key_changed``, ``too_many_push_devices`` or ``push_device_busy``; 503 while push
    is off."""
    vapid_key(db, _subkey(request))
    endpoint = checked_endpoint(body.endpoint)
    keys = browser_keys(body.keys.p256dh, body.keys.auth)
    given_key = body.application_server_key
    server_key = None if given_key is None else application_server_key(given_key)
    user_id = session.user_id
    choices = Choices(label=body.label, hide_content=body.hide_content)
    try:
        row = subscribe(
            db,
            session,
            endpoint,
            keys,
            server_key=server_key,
            replaces=body.replaces,
            choices=choices,
        )
    except SessionEnded:
        raise HTTPException(status_code=401, detail="Not authenticated") from None
    return DeviceOut.of(user_device(db, user_id, row.id), session)


@push_router.patch("/devices/{device_id}")
def change_one_device(
    device_id: DeviceId,
    body: DeviceChange,
    db: DbSession,
    user: CurrentUser,
    session: CurrentSession,
) -> DeviceOut:
    """Rename it, or choose whether its notifications show the sender and subject."""
    given = body.model_fields_set
    device = change_device(
        db,
        user.id,
        device_id,
        label=body.label,
        clear_label="label" in given and body.label is None,
        hide_content=body.hide_content,
    )
    return DeviceOut.of(device, session)


class TestPushOut(BaseModel):
    job_id: int
    device_id: int
    queued_at: datetime
    """Its outcome is the device's ``last_ok_at`` or ``last_error_at`` once later than this."""


@push_router.post("/devices/current/test", status_code=202)
def push_test_current(
    request: Request, db: DbSession, user: CurrentUser, session: CurrentSession
) -> TestPushOut:
    """Queue a test push to this browser's device: 404 ``push_device_not_found`` without one."""
    vapid_key(db, _subkey(request))  # first: a key replaced now takes every device with it
    current = next(
        (d for d in user_devices(db, user.id) if d.subscription.session_id == session.id),
        None,
    )
    if current is None:
        raise Refusal("not_found", "push_device_not_found", "No such device")
    return _queue_test(request, db, user.id, current)


@push_router.post("/devices/{device_id}/test", status_code=202)
def push_test_device(
    device_id: DeviceId,
    request: Request,
    db: DbSession,
    user: CurrentUser,
    _session: CurrentSession,
) -> TestPushOut:
    """Queue a test push to the device, at high urgency: 409 ``push_device_signed_out`` when its
    session expired, 429 ``push_test_limited`` past ``TESTS_PER_MINUTE``, 503 while push is
    off."""
    vapid_key(db, _subkey(request))  # first: a key replaced now takes every device with it
    return _queue_test(request, db, user.id, user_device(db, user.id, device_id))


def _queue_test(request: Request, db: DbSession, user_id: int, device: Device) -> TestPushOut:
    if not device.signed_in:
        msg = "This device's session ended: sign in there again to get notifications."
        raise Refusal("conflict", "push_device_signed_out", msg)
    limit: RateLimit = request.app.state.push_test_limit
    if not limit.allow(str(user_id)):
        msg = "Too many test notifications in a short time; try again in a minute."
        raise Refusal("busy", "push_test_limited", msg)
    from mailroom.worker.tasks import defer_push

    device_id = device.subscription.id
    queued_at = datetime.now(UTC)
    job_id = defer_push(db, user_id=user_id, push=TEST_PUSH, device_ids=[device_id], urgency="high")
    db.commit()
    return TestPushOut(job_id=job_id, device_id=device_id, queued_at=queued_at)


@push_router.delete("/devices/{device_id}", status_code=204)
def remove_one_device(
    device_id: DeviceId, db: DbSession, user: CurrentUser, _session: CurrentSession
) -> None:
    remove_device(db, user.id, device_id)
