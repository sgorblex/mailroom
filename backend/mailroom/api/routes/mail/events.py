"""Live updates (``docs/requirements/mail-client.md``, *Live updates*): the signed-in user's
server-sent event stream, which holds the viewing interest of the folder its browser shows, and
the route that points an open stream at another folder."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Final

import anyio
from fastapi import Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from mailroom.api.deps import CurrentUser, DbSession, SessionCookie
from mailroom.api.routes.mail._shared import mail_router
from mailroom.auth.sessions import session_user
from mailroom.errors import Refusal
from mailroom.mail import service
from mailroom.mail.index import drop_interest, hold_interests
from mailroom_core.config import MAX_SAFE_INTEGER

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Sequence

    from sqlalchemy.orm import Session

    from mailroom.mail.events import EventHub, Interest, Stream

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS: Final = 25.0
"""A comment this often keeps proxies from closing a quiet stream and renews its interest."""
_HEARTBEAT: Final = b": heartbeat\n\n"
_OPEN: Final = b": open\n\n"
"""Sent once the interest is held, so that a proxy passes the headers on at once."""
_UNAVAILABLE: Final = "Live updates are not available now."
_HALF_INTEREST: Final = "Name both the account and the folder viewed, or neither."
_NO_STREAM: Final = "That live update stream is not open here."
_STREAM_NAME: Final = r"^[A-Za-z0-9_-]{16,64}$"
_EVENT_ID: Final = r"^[0-9a-f]{1,16}:[0-9]{1,19}$"
VIEWED_FOLDERS: Final = 10
"""A view's folders one stream holds at most. Each is a row renewed at every heartbeat; the
worker's IDLE still watches one viewed folder per account (``worker.idle``), the rest kept
fresh by the index's turns: more would cost renewals and no watch."""


@mail_router.get("/events", response_class=StreamingResponse)
async def mail_events(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    session_cookie: SessionCookie = None,
    account: Annotated[int | None, Query(ge=1, le=MAX_SAFE_INTEGER)] = None,
    folder: Annotated[str | None, Query(min_length=1, max_length=service.MAX_FOLDER)] = None,
    name: Annotated[str | None, Query(pattern=_STREAM_NAME)] = None,
    since: Annotated[str | None, Query(pattern=_EVENT_ID)] = None,
) -> StreamingResponse:
    """The user's live updates as server-sent events, until the browser goes or its session
    ends. ``account`` and ``folder`` (both, or neither) name the folder the browser views, which
    the worker then keeps fresh; ``name``, the browser's for the stream, lets it point the stream
    at another folder (``POST /mail/events/interest``); ``since``, the last event's id it
    received on a stream that closed, brings first what it missed, when this process kept it."""
    hub: EventHub | None = request.app.state.mail_events
    if hub is None:
        raise Refusal("unavailable", "events_unavailable", _UNAVAILABLE)
    interest = _interest(account, folder)
    hub.check_capacity(user.id)
    return StreamingResponse(
        _stream(hub, user.id, interest, db, session_cookie, name=name, since=since),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no"},
    )


def _interest(account: int | None, folder: str | None) -> Interest | None:
    if (account is None) != (folder is None):
        raise Refusal("invalid", "invalid_interest", _HALF_INTEREST)
    if account is None or folder is None:
        return None
    return (account, "INBOX" if folder.upper() == "INBOX" else folder)


class ViewedFolder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    account: int = Field(ge=1, le=MAX_SAFE_INTEGER)
    folder: str = Field(min_length=1, max_length=service.MAX_FOLDER)


class ViewingChange(BaseModel):
    """The stream ``stream`` (its ``name``) now views ``folder`` of ``account`` (both null:
    none), and ``folders``, a view's."""

    model_config = ConfigDict(extra="forbid")

    stream: str = Field(pattern=_STREAM_NAME)
    account: int | None = Field(ge=1, le=MAX_SAFE_INTEGER)
    folder: str | None = Field(min_length=1, max_length=service.MAX_FOLDER)
    folders: list[ViewedFolder] = Field(default_factory=list, max_length=VIEWED_FOLDERS)


@mail_router.post("/events/interest", status_code=204, response_class=Response)
async def change_viewing(
    request: Request, db: DbSession, user: CurrentUser, change: ViewingChange
) -> Response:
    """Point the user's open stream ``stream`` at other folders in place: it holds the new
    folders' interest and lets the old ones go, as a stream opened and closed would, and loses
    no event as a new stream would. 404 ``stream_not_found`` when no stream of the user's in
    this API process has that name (it closed, or it was opened elsewhere): the browser opens a
    new one."""
    hub: EventHub | None = request.app.state.mail_events
    if hub is None:
        raise Refusal("unavailable", "events_unavailable", _UNAVAILABLE)
    shown = _interest(change.account, change.folder)
    viewed = [_interest(each.account, each.folder) for each in change.folders]
    interests = tuple(dict.fromkeys(i for i in (shown, *viewed) if i is not None))
    stream = hub.find(user.id, change.stream)
    if stream is None:
        raise Refusal("not_found", "stream_not_found", _NO_STREAM, coded=True)
    before, stream.interests = stream.interests, interests
    added = [interest for interest in interests if interest not in before]
    if added:
        await run_in_threadpool(_hold_some, db, user.id, added)
        # The stream closed meanwhile, dropping the interests before they were held: drop them.
        if hub.find(user.id, change.stream) is not stream:
            await _drop_unviewed(hub, db, user.id, added)
    await _drop_unviewed(hub, db, user.id, [i for i in before if i not in interests])
    return Response(status_code=204)


def _hold_some(db: Session, user_id: int, interests: Sequence[Interest]) -> None:
    try:
        hold_interests(db, user_id, interests, datetime.now(UTC), announce=True)
        db.commit()
    except Exception as error:
        _interest_failed(db, user_id, error)


async def _drop_unviewed(
    hub: EventHub, db: Session, user_id: int, interests: Sequence[Interest]
) -> None:
    """Drop those of ``interests`` that none of the user's open streams views."""
    for interest in interests:
        if not hub.viewing(user_id, interest):
            await run_in_threadpool(_drop, db, user_id, interest)


async def _stream(
    hub: EventHub,
    user_id: int,
    interest: Interest | None,
    db: Session,
    token: str | None,
    *,
    name: str | None = None,
    since: str | None = None,
) -> AsyncIterator[bytes]:
    # Registered here, not in the route: a body that never starts (the browser gone before it)
    # must not leave its stream behind.
    try:
        stream = hub.open(user_id, interest, name=name, since=since)
    except Refusal:
        return
    loop = asyncio.get_running_loop()
    try:
        if not await run_in_threadpool(_hold, db, stream, token, announce=True):
            return
        yield _OPEN
        beat_at = loop.time() + HEARTBEAT_SECONDS
        while True:
            try:
                event = await asyncio.wait_for(stream.queue.get(), max(beat_at - loop.time(), 0.0))
            except TimeoutError:
                if not await run_in_threadpool(_hold, db, stream, token, announce=False):
                    return
                yield _HEARTBEAT
                beat_at = loop.time() + HEARTBEAT_SECONDS
                continue
            if event is None or stream.ended:
                return
            yield event.encode()
    finally:
        hub.close_stream(stream)
        with anyio.CancelScope(shield=True):
            await _drop_unviewed(hub, db, stream.user_id, stream.interests)


def _hold(db: Session, stream: Stream, token: str | None, *, announce: bool) -> bool:
    """Hold (or renew) the stream's interest while the session that opened it lasts; False once
    it has ended (signed out, expired). The session's transaction ends either way, so no
    connection stays checked out while the stream waits."""
    try:
        user = session_user(db, token)
        if user is None or user.id != stream.user_id:
            db.rollback()
            return False
        now = datetime.now(UTC)
        hold_interests(db, stream.user_id, stream.interests, now, announce=announce)
        db.commit()
    except Exception as error:
        _interest_failed(db, stream.user_id, error)
    return True


def _drop(db: Session, user_id: int, interest: Interest) -> None:
    try:
        drop_interest(db, user_id, *interest)
        db.commit()
    except Exception as error:
        _interest_failed(db, user_id, error)


def _interest_failed(db: Session, user_id: int, error: Exception) -> None:
    db.rollback()
    logger.warning(
        "mail_interest_failed",
        extra={"event": "mail_interest_failed", "user_id": user_id, "error": type(error).__name__},
    )
