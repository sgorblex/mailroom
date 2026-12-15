"""Live updates for the web client (``docs/requirements/mail-client.md``, *Live updates*): what the
index's changes announced on ``NOTIFY_CHANNEL`` become for the browsers of their user.

Each API process LISTENs on ``NOTIFY_CHANNEL`` on one connection of its own (``EventHub``), from
startup to shutdown. A notification carries ids only; for a user with an open stream in this
process, the hub reads the folder's row (and the new mail's) after the commit that announced it
and hands the events to each of that user's streams. A stream's queue is bounded: one that falls
``QUEUE_BOUND`` events behind is dropped, and its browser connects again and reads afresh.

The events, each the user's own: ``folder_changed`` (the folder's counts), ``sync`` (its state
and how many messages it holds, while it is not ready and when it becomes ready), ``new_mail``
(how many unread messages arrived, with the ref, sender, subject and preview of the newest
``NEW_MAIL_SHOWN``, for the user's own browser to notify) and ``suggestion`` (a new filter
suggestion's id, for the web to offer it). Mail-derived text goes to the stream
only, never to a log.

Each event handed out gets an id, ``<epoch>:<seq>`` (``epoch`` drawn as the hub starts, ``seq``
counting up), and the hub keeps a user's last ``REPLAY_BOUND`` events in memory while the user
has a stream open and ``REPLAY_SECONDS`` after the last one closed: a stream opened again with the
last id its browser received (``since``) gets those it missed first, when the hub holds all of
them (same epoch, none dropped since); otherwise none, and the browser reads afresh. A stream
opened with a name of its browser's (``name``) can be pointed at another folder in place
(``EventHub.find``), without closing it.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Final, Literal

import anyio.to_thread
import psycopg
from sqlalchemy import any_, literal, not_, select

from mailroom.errors import Refusal
from mailroom.mail.index import NOTIFY_CHANNEL
from mailroom.mail.index import reads as index_reads
from mailroom.models import MailIndexFolder, MailIndexMessage
from mailroom_core import mail as core

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sqlalchemy.orm import Session, sessionmaker

logger = logging.getLogger(__name__)

QUEUE_BOUND: Final = 100
"""Events a stream may fall behind before it is dropped."""
STREAMS_PER_USER: Final = 10
"""Open streams per user in one API process; one more is ``busy``."""
NEW_MAIL_SHOWN: Final = 3
"""The newest messages a ``new_mail`` event names."""
TEXT_SHOWN: Final = 200
"""Characters of a sender or subject a ``new_mail`` event carries at most."""
RELISTEN_SECONDS: Final = 5.0
"""The pause before a lost LISTEN connection is opened again."""
REPLAY_BOUND: Final = 50
"""A user's latest events kept for a stream that connects again."""
REPLAY_SECONDS: Final = 300.0
"""How long a user's events are kept after their last stream closed."""
_TOO_MANY: Final = "Too many live update streams are open; close a tab and try again."
_SEEN: Final = "\\Seen"

type EventName = Literal["folder_changed", "new_mail", "suggestion", "sync"]
type Interest = tuple[int, str]
"""A folder a stream's browser is viewing: its account's id and its path."""


@dataclass(frozen=True, slots=True)
class MailEvent:
    name: EventName
    data: dict[str, Any]
    id: str | None = None
    """``<epoch>:<seq>``, given by the hub as it hands the event out."""

    def encode(self) -> bytes:
        """As a server-sent event; JSON escapes every line break the data holds."""
        data = json.dumps(self.data, ensure_ascii=False, separators=(",", ":"))
        named = "" if self.id is None else f"id: {self.id}\n"
        return f"{named}event: {self.name}\ndata: {data}\n\n".encode()


@dataclass(frozen=True, slots=True)
class IndexNote:
    """A notification on ``NOTIFY_CHANNEL``."""

    user_id: int
    account_id: int
    folder_id: int
    new: tuple[int, int] | None = None

    @classmethod
    def parse(cls, payload: str) -> IndexNote | None:
        try:
            note = json.loads(payload)
            new = note.get("new")
            return cls(
                user_id=int(note["user_id"]),
                account_id=int(note["account_id"]),
                folder_id=int(note["folder_id"]),
                new=None if new is None else (int(new[0]), int(new[1])),
            )
        except ValueError, TypeError, KeyError, IndexError, AttributeError:
            return None


@dataclass(frozen=True, slots=True)
class SuggestionNote:
    """A new filter suggestion of the user's, announced on ``NOTIFY_CHANNEL`` by the worker
    (``mailroom.suggestions.engine.refresh``): a ``suggestion`` event, its id only."""

    user_id: int
    suggestion: int

    @classmethod
    def parse(cls, payload: str) -> SuggestionNote | None:
        try:
            note = json.loads(payload)
            if "suggestion" not in note:
                return None
            return cls(user_id=int(note["user_id"]), suggestion=int(note["suggestion"]))
        except ValueError, TypeError, KeyError, AttributeError:
            return None


def folder_events(db: Session, note: IndexNote, states: dict[int, str]) -> list[MailEvent]:
    """The events ``note`` stands for, read from the index now. ``states``: each folder's state
    as last seen, kept up to date here, so that a ``sync`` event goes out while a folder is not
    ready and once when it becomes ready."""
    row = db.scalar(
        select(MailIndexFolder).where(
            MailIndexFolder.id == note.folder_id,
            MailIndexFolder.user_id == note.user_id,
            MailIndexFolder.account_id == note.account_id,
        )
    )
    if row is None or not row.enabled:
        return []
    events = [
        MailEvent(
            "folder_changed",
            {
                "account": row.account_id,
                "folder": row.path,
                "unread": row.unread_count,
                "total": row.message_count,
            },
        )
    ]
    last = states.get(row.id)
    states[row.id] = row.state
    if row.state != "ready" or (last is not None and last != "ready"):
        events.append(
            MailEvent(
                "sync",
                {
                    "account": row.account_id,
                    "folder": row.path,
                    "state": row.state,
                    "progress": row.message_count,
                },
            )
        )
    if note.new is not None and row.uid_validity is not None:
        arrived = _new_mail(db, row, note.new)
        if arrived is not None:
            events.append(arrived)
    return events


def _new_mail(db: Session, row: MailIndexFolder, new: tuple[int, int]) -> MailEvent | None:
    """The unread messages stored with UIDs in ``new``; on Gmail (rows with a message id), All
    Mail's that carry INBOX's label, as INBOX's."""
    low, high = new
    query = (
        select(MailIndexMessage)
        .where(
            MailIndexMessage.folder_id == row.id,
            MailIndexMessage.user_id == row.user_id,
            MailIndexMessage.uid.between(low, high),
            not_(literal(_SEEN) == any_(MailIndexMessage.flags)),
        )
        .order_by(MailIndexMessage.received.desc(), MailIndexMessage.uid.desc())
    )
    found: Sequence[MailIndexMessage] = db.scalars(query).all()
    folder = row.path
    if any(message.gm_msgid is not None for message in found):
        found = [message for message in found if index_reads.INBOX_LABEL in message.labels]
        folder = "INBOX"
    if not found:
        return None
    assert row.uid_validity is not None
    return MailEvent(
        "new_mail",
        {
            "account": row.account_id,
            "folder": folder,
            "count": len(found),
            "messages": [
                {
                    "ref": core.format_ref(
                        core.MessageRef(row.account_id, row.path, row.uid_validity, message.uid)
                    ),
                    "sender": _sender(message)[:TEXT_SHOWN],
                    "subject": message.subject[:TEXT_SHOWN],
                    "preview": (message.snippet or "")[:TEXT_SHOWN],
                }
                for message in found[:NEW_MAIL_SHOWN]
            ],
        },
    )


def _sender(message: MailIndexMessage) -> str:
    for person in message.sender:
        shown = person.get("name") or person.get("address")
        if shown:
            return str(shown)
    return ""


@dataclass(eq=False, slots=True)
class Stream:
    """One open stream of ``user_id``'s; ``interests``, the folders its browser views (the one
    shown, or a view's); ``name``, what its browser calls it, to change them in place."""

    user_id: int
    interests: tuple[Interest, ...]
    name: str | None = None
    queue: asyncio.Queue[MailEvent | None] = field(
        default_factory=lambda: asyncio.Queue(QUEUE_BOUND)
    )
    ended: bool = False
    """Dropped or shut down: the stream ends at its next read."""

    def end(self) -> None:
        self.ended = True
        with contextlib.suppress(asyncio.QueueFull):
            self.queue.put_nowait(None)


@dataclass(eq=False, slots=True)
class _Replay:
    """A user's latest events, ``(seq, event)``; ``after``: every event of the user's with a
    greater ``seq`` is here or was dropped, the greatest dropped being ``dropped``."""

    after: int
    events: deque[tuple[int, MailEvent]] = field(default_factory=lambda: deque(maxlen=REPLAY_BOUND))
    dropped: int = 0
    left_at: float | None = None
    """When the user's last stream closed (``time.monotonic``); None while one is open."""

    def add(self, seq: int, event: MailEvent) -> None:
        if len(self.events) == self.events.maxlen:
            self.dropped = self.events[0][0]
        self.events.append((seq, event))

    def since(self, seq: int) -> list[MailEvent] | None:
        """The events after ``seq``; None when some may be missing."""
        if seq < self.after or seq < self.dropped:
            return None
        return [event for each, event in self.events if each > seq]


class EventHub:
    """One API process's LISTEN connection and its users' open streams. ``sessions`` gives the
    app's session factory (None while the database is unavailable); ``connect`` opens the
    autocommit connection that LISTENs."""

    def __init__(
        self,
        sessions: Callable[[], sessionmaker[Session] | None],
        connect: Callable[[], Any],
    ) -> None:
        self._sessions = sessions
        self._connect = connect
        self._streams: dict[int, list[Stream]] = {}
        self._replays: dict[int, _Replay] = {}
        self._states: dict[int, str] = {}
        self._epoch = secrets.token_hex(4)
        self._seq = 0
        self._task: asyncio.Task[None] | None = None
        self.listening = asyncio.Event()
        """Set while the LISTEN connection is open."""

    def start(self) -> None:
        self._task = asyncio.create_task(self._listen(), name="mail-events")

    async def close(self) -> None:
        """Stop listening and end every stream."""
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        for streams in self._streams.values():
            for stream in streams:
                stream.end()

    def check_capacity(self, user_id: int) -> None:
        """``busy`` when the user already holds ``STREAMS_PER_USER`` streams."""
        if len(self._streams.get(user_id, ())) >= STREAMS_PER_USER:
            raise Refusal("busy", "too_many_streams", _TOO_MANY)

    def open(
        self,
        user_id: int,
        interest: Interest | None,
        *,
        name: str | None = None,
        since: str | None = None,
    ) -> Stream:
        """A new stream of the user's, holding first what the user missed after the event
        ``since`` when the hub kept all of it; ``busy`` past ``STREAMS_PER_USER``. A stream of
        the user's already called ``name`` loses it."""
        self.check_capacity(user_id)
        self._prune()
        stream = Stream(user_id, () if interest is None else (interest,), name)
        streams = self._streams.setdefault(user_id, [])
        for other in streams:
            if name is not None and other.name == name:
                other.name = None
        streams.append(stream)
        replay = self._replays.get(user_id)
        if replay is None:
            self._replays[user_id] = _Replay(after=self._seq)
        else:
            replay.left_at = None
            for event in self._missed(replay, since):
                stream.queue.put_nowait(event)
        return stream

    def _missed(self, replay: _Replay, since: str | None) -> list[MailEvent]:
        epoch, _, seq = (since or "").partition(":")
        if epoch != self._epoch or not seq.isdecimal():
            return []
        return replay.since(int(seq)) or []

    def find(self, user_id: int, name: str) -> Stream | None:
        """The user's open stream called ``name``."""
        return next((s for s in self._streams.get(user_id, ()) if s.name == name), None)

    def close_stream(self, stream: Stream) -> None:
        streams = self._streams.get(stream.user_id, [])
        if stream in streams:
            streams.remove(stream)
        if not streams:
            self._streams.pop(stream.user_id, None)
            replay = self._replays.get(stream.user_id)
            if replay is not None:
                replay.left_at = time.monotonic()

    def _prune(self) -> None:
        """Forget the events of the users whose last stream closed ``REPLAY_SECONDS`` ago."""
        now = time.monotonic()
        for user_id, replay in list(self._replays.items()):
            if replay.left_at is not None and now - replay.left_at > REPLAY_SECONDS:
                del self._replays[user_id]

    def viewing(self, user_id: int, interest: Interest) -> bool:
        """Whether one of the user's open streams views ``interest``."""
        return any(interest in stream.interests for stream in self._streams.get(user_id, ()))

    def publish(self, user_id: int, events: Sequence[MailEvent]) -> None:
        """Hand ``events`` to each of the user's streams, each with its id, and keep them for a
        stream that connects again; drop a stream whose queue is full."""
        replay = self._replays.get(user_id)
        if replay is None:
            return
        numbered = []
        for event in events:
            self._seq += 1
            numbered.append(replace(event, id=f"{self._epoch}:{self._seq}"))
            replay.add(self._seq, numbered[-1])
        for stream in list(self._streams.get(user_id, ())):
            for event in numbered:
                try:
                    stream.queue.put_nowait(event)
                except asyncio.QueueFull:
                    logger.warning(
                        "mail_events_dropped",
                        extra={"event": "mail_events_dropped", "user_id": user_id},
                    )
                    stream.end()
                    self.close_stream(stream)
                    break

    async def _listen(self) -> None:
        failed = False
        while True:
            try:
                async with await self._connect() as connection:
                    await connection.execute(f"LISTEN {NOTIFY_CHANNEL}")
                    self.listening.set()
                    failed = False
                    async for notification in connection.notifies():
                        await self._dispatch(notification.payload)
            except Exception as error:
                self.listening.clear()
                if not failed:
                    logger.warning(
                        "Could not listen for mail index changes: %s", type(error).__name__
                    )
                failed = True
                await asyncio.sleep(RELISTEN_SECONDS)

    async def _dispatch(self, payload: str) -> None:
        suggested = SuggestionNote.parse(payload)
        if suggested is not None:
            self._prune()
            if suggested.user_id in self._replays:
                event = MailEvent("suggestion", {"id": suggested.suggestion})
                self.publish(suggested.user_id, [event])
            return
        note = IndexNote.parse(payload)
        self._prune()
        if note is None or note.user_id not in self._replays:
            return
        sessions = self._sessions()
        if sessions is None:
            return

        def read() -> list[MailEvent]:
            with sessions() as db:
                return folder_events(db, note, self._states)

        try:
            events = await anyio.to_thread.run_sync(read)
        except Exception as error:
            # Its text may quote anything, mail included: the log names its type only.
            logger.warning(
                "mail_events_read_failed",
                extra={
                    "event": "mail_events_read_failed",
                    "user_id": note.user_id,
                    "error": type(error).__name__,
                },
            )
            return
        self.publish(note.user_id, events)


def listen_connection(url: str) -> Callable[[], Any]:
    """Opens the hub's autocommit connection to ``url`` (libpq's form)."""

    async def connect() -> psycopg.AsyncConnection[Any]:
        return await psycopg.AsyncConnection.connect(url, autocommit=True)

    return connect
