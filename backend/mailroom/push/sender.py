"""Sending a push message to a user's devices: encrypted for each (``encryption``), signed with the
instance's key (``vapid``), POSTed through ``safe_fetch`` to the endpoint, whose host is checked
against the push services' list and its addresses again at send time (DNS may have changed since
the browser subscribed). No redirect is followed, every wait is short and the answer is read up
to ``MAX_ANSWER`` octets.

What the push service answers decides the device's fate (``Outcome``): 2xx is taken (its
``last_ok_at``); 404 and 410 mean the subscription is gone (the device is deleted); 429, 5xx, a
timeout or a failed connection are tried again later, ``MAX_ATTEMPTS`` in all (``Retry-After``
respected up to ``MAX_RETRY_AFTER``), then recorded; anything else (400, 401, 403: the VAPID
key not the one the browser subscribed with; 413) is recorded at once. A record is a short code
(``http_403``, ``timeout``), never the endpoint, a key or the payload; nor do logs carry them.

A device whose session expired gets nothing (it is deleted once the session is swept). Nothing
here holds a mailbox's lock or a database transaction while it waits on the network."""

from __future__ import annotations

import functools
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import TYPE_CHECKING, Final, Literal

import anyio
import httpx
from sqlalchemy import delete, select, update

from mailroom.models import PushSubscription, UserSession
from mailroom.net.safe_fetch import Fetched, FetchError, resolve, safe_fetch
from mailroom.push.encryption import encrypt
from mailroom.push.endpoints import is_push_service
from mailroom.push.keys import vapid_key
from mailroom.push.payload import encoded, for_device
from mailroom.push.vapid import authorization, push_contact

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Mapping

    from sqlalchemy.orm import Session

    from mailroom.net.safe_fetch import Resolver
    from mailroom.push.keys import VapidKey
    from mailroom.push.payload import PushPayload
    from mailroom.push.sealed_key import PushSubkey

logger = logging.getLogger(__name__)

type Urgency = Literal["very-low", "low", "normal", "high"]
URGENCIES: Final[frozenset[str]] = frozenset({"very-low", "low", "normal", "high"})
TTL_SECONDS: Final = 86400
"""How long a push service keeps a message for a device that is offline."""
MAX_ATTEMPTS: Final = 4
"""Sends of one message to one device at most: the first and three retries."""
BACKOFF_SECONDS: Final = (30, 120, 480)
"""The wait before each retry, without a ``Retry-After``."""
MIN_RETRY_AFTER: Final = 5
MAX_RETRY_AFTER: Final = 900
"""A ``Retry-After`` is kept within these seconds."""
MAX_ANSWER: Final = 4096
"""A push service answers with little or nothing; more is not read."""
CONNECT_SECONDS: Final = 5.0
READ_SECONDS: Final = 10.0
DEADLINE_SECONDS: Final = 15.0
_TOPIC: Final = re.compile(r"[A-Za-z0-9_-]{1,32}")
_RETRIED_PROBLEMS: Final = frozenset({"timeout", "failed", "unresolved"})

type Post = Callable[[str, bytes, Mapping[str, str]], Fetched]
"""POST a body with headers to an endpoint: ``FetchError`` when it could not."""


@dataclass(frozen=True, slots=True)
class SafePost:
    """``Post`` through ``safe_fetch``; tests give a resolver and a transport."""

    resolver: Resolver = resolve
    transport: httpx.AsyncBaseTransport | None = None

    def __call__(self, endpoint: str, body: bytes, headers: Mapping[str, str]) -> Fetched:
        fetch = functools.partial(
            safe_fetch,
            endpoint,
            max_bytes=MAX_ANSWER,
            headers=headers,
            content=body,
            connect_timeout=CONNECT_SECONDS,
            read_timeout=READ_SECONDS,
            deadline=DEADLINE_SECONDS,
            resolver=self.resolver,
            transport=self.transport,
        )
        return anyio.run(fetch)


@dataclass(frozen=True, slots=True)
class Outcome:
    device_id: int
    result: Literal["ok", "gone", "error", "retry"]
    code: str | None = None
    """The short code recorded or retried for."""
    retry_after: int | None = None
    """Seconds to wait before the retry."""


@dataclass(frozen=True, slots=True)
class _Target:
    id: int
    endpoint: str
    p256dh: bytes
    auth: bytes
    hide_content: bool


def is_topic(topic: str) -> bool:
    """A ``Topic`` header's value (RFC 8030, Section 5.4): 32 base64url characters at most."""
    return _TOPIC.fullmatch(topic) is not None


def send_push(
    db: Session,
    subkey: PushSubkey | None,
    user_id: int,
    payload: PushPayload,
    *,
    device_ids: Collection[int] | None = None,
    urgency: Urgency = "normal",
    topic: str | None = None,
    attempt: int = 1,
    post: Post | None = None,
) -> list[Outcome]:
    """Push ``payload`` to the user's devices whose session is live (only ``device_ids``, when
    given), recording each answer and committing; the outcomes, the retries among them for the
    caller to queue. Nothing is sent without the secrets key."""
    if topic is not None and not is_topic(topic):
        msg = "not a Topic"
        raise ValueError(msg)
    if subkey is None:
        logger.warning("push_skipped", extra={"event": "push_skipped", "reason": "no_key"})
        return []
    key = vapid_key(db, subkey)
    targets = _targets(db, user_id, device_ids)
    db.commit()  # Nothing is held while the push services answer.
    sub = push_contact()
    outcomes = []
    for target in targets:
        # One device's failure is no other's: the rest are still sent, every retry still queued.
        try:
            outcome = _send_one(
                key, target, payload, urgency, topic, sub, attempt, post or SafePost()
            )
        except Exception as error:
            _failed(user_id, target.id, error)
            outcome = Outcome(target.id, "error", "internal")
        try:
            _record(db, user_id, outcome, attempt)
        except Exception as error:
            db.rollback()
            _failed(user_id, target.id, error)
        outcomes.append(outcome)
    return outcomes


def _failed(user_id: int, device_id: int, error: Exception) -> None:
    """Only the error's type: its text may name the push service's host."""
    logger.warning(
        "push_failed",
        extra={
            "event": "push_failed",
            "user_id": user_id,
            "device_id": device_id,
            "error_type": type(error).__name__,
        },
    )


def _targets(db: Session, user_id: int, device_ids: Collection[int] | None) -> list[_Target]:
    query = (
        select(PushSubscription)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(
            PushSubscription.user_id == user_id,
            UserSession.expires_at > datetime.now(UTC),
        )
        .order_by(PushSubscription.id)
    )
    if device_ids is not None:
        query = query.where(PushSubscription.id.in_(list(device_ids)))
    return [
        _Target(row.id, row.endpoint, row.p256dh, row.auth, row.hide_content)
        for row in db.scalars(query)
    ]


def _send_one(
    key: VapidKey,
    target: _Target,
    payload: PushPayload,
    urgency: Urgency,
    topic: str | None,
    sub: str | None,
    attempt: int,
    post: Post,
) -> Outcome:
    if not is_push_service(httpx.URL(target.endpoint).host):
        return Outcome(target.id, "error", "service_unknown")
    plaintext = encoded(for_device(payload, hide_content=target.hide_content))
    body = encrypt(plaintext, target.p256dh, target.auth)
    headers = {
        "TTL": str(TTL_SECONDS),
        "Urgency": urgency,
        "Content-Encoding": "aes128gcm",
        "Authorization": authorization(key, target.endpoint, sub=sub),
    }
    if topic is not None:
        headers["Topic"] = topic
    try:
        answer = post(target.endpoint, body, headers)
    except FetchError as error:
        if error.problem == "too_large" and error.status is not None:
            return _answered(target.id, error.status, None, attempt)
        if error.problem in _RETRIED_PROBLEMS:
            return _retried(target.id, error.problem, None, attempt)
        return Outcome(target.id, "error", error.problem)
    return _answered(target.id, answer.status_code, answer.retry_after, attempt)


def _answered(device_id: int, status: int, retry_after: str | None, attempt: int) -> Outcome:
    if 200 <= status < 300:
        return Outcome(device_id, "ok")
    if status in {404, 410}:
        return Outcome(device_id, "gone", f"http_{status}")
    if status == 429 or 500 <= status < 600:
        return _retried(device_id, f"http_{status}", retry_after, attempt)
    return Outcome(device_id, "error", f"http_{status}")


def _retried(device_id: int, code: str, retry_after: str | None, attempt: int) -> Outcome:
    if attempt >= MAX_ATTEMPTS:
        return Outcome(device_id, "error", code)
    wait = retry_after_seconds(retry_after)
    if wait is None:
        wait = BACKOFF_SECONDS[min(attempt, len(BACKOFF_SECONDS)) - 1]
    return Outcome(device_id, "retry", code, wait)


def retry_after_seconds(value: str | None, now: datetime | None = None) -> int | None:
    """A ``Retry-After`` (seconds, or an HTTP date) as seconds within ``MIN_RETRY_AFTER`` and
    ``MAX_RETRY_AFTER``; None when absent or unreadable."""
    if value is None:
        return None
    value = value.strip()
    if value.isdecimal():
        seconds = int(value)
    else:
        try:
            when = parsedate_to_datetime(value)
        except TypeError, ValueError:
            return None
        if when.tzinfo is None:
            return None
        seconds = int((when - (now or datetime.now(UTC))).total_seconds())
    return max(MIN_RETRY_AFTER, min(MAX_RETRY_AFTER, seconds))


def _record(db: Session, user_id: int, outcome: Outcome, attempt: int) -> None:
    device = PushSubscription.id == outcome.device_id
    now = datetime.now(UTC)
    if outcome.result == "ok":
        db.execute(
            update(PushSubscription)
            .where(device)
            .values(last_ok_at=now, last_error=None, last_error_at=None)
        )
    elif outcome.result == "gone":
        db.execute(delete(PushSubscription).where(device))
    elif outcome.result == "error":
        db.execute(
            update(PushSubscription)
            .where(device)
            .values(last_error=outcome.code, last_error_at=now)
        )
    db.commit()
    extra: dict[str, object] = {
        "event": f"push_{outcome.result if outcome.result != 'ok' else 'sent'}",
        "user_id": user_id,
        "device_id": outcome.device_id,
        "attempt": attempt,
    }
    if outcome.code is not None:
        extra["code"] = outcome.code
    if outcome.retry_after is not None:
        extra["retry_after"] = outcome.retry_after
    level = logging.INFO if outcome.result in {"ok", "gone"} else logging.WARNING
    logger.log(level, str(extra["event"]), extra=extra)
