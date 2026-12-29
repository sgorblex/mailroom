"""Held sends (``docs/requirements/mail-client.md``, *Send state machine*): one mechanism for
undo send and send later. ``schedule_send`` checks a draft as Send would and holds it: a
``held`` row of ``app.scheduled_send`` and the worker's job ``send_draft`` from ``send_at``,
written in one transaction (``mailroom.worker.sends`` sends it, through ``send_held``);
``hold_send`` holds the user's Send for an Undo. ``cancel_scheduled`` deletes both while the job
has not taken the row, leaving the draft in Drafts, and ``reschedule`` defers the job again;
``read_scheduled`` and ``list_scheduled`` read them. ``schedule_later`` is send later's:
``schedule_send`` at a time still to come."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Final, cast

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from mailroom.accounts.store import load_accounts
from mailroom.audit import WEB, AuditTrail, Origin
from mailroom.errors import Refusal
from mailroom.mail.index.threads import answered_thread_key, message_thread_keys
from mailroom.mail.service._shared import (
    _Accounts,
    _accounts,
    _call,
    _message_ref,
    _special_path,
)
from mailroom.mail.service.compose import (
    DRAFT_GONE,
    SEND_HOLDS_THE_DRAFT,
    _deliverable,
    _send_key,
    _writable,
    sent_elsewhere,
    within_reach,
)
from mailroom.mail.service.send import (
    deliver_admitted,
    draft_unsettled,
    sent_changes,
    settled_folders,
)
from mailroom.models import ApiToken, ScheduledSend
from mailroom.oauth.models import OAuthClient
from mailroom_core import mail as core
from mailroom_core import send as gate

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence
    from contextlib import AbstractContextManager

    from sqlalchemy.orm import Session

    from mailroom.context import AppContext
    from mailroom.filters.changes import Changes
    from mailroom.reach import Reach
    from mailroom_core.config import AccountConfig, TimeZoneName
    from mailroom_core.mail import (
        AuditResult,
        Authoriser,
        Draft,
        MailConnections,
        MessageRef,
        Note,
    )
    from mailroom_core.store import AccountStore

logger = logging.getLogger(__name__)

SENT: Final = "ok"
"""``send_held``'s outcome once the gate delivered the held send's key, then or before."""
MAX_AHEAD: Final = timedelta(days=366)
"""How far ahead a send can be held."""
SEND_STARTED: Final = "This draft is being sent, or was sent already."
ALREADY_SCHEDULED: Final = "This draft is scheduled already: cancel that first."
NOT_AHEAD: Final = "A send time must be in the future."
TOO_FAR: Final = "A send can be held for a year at most."
SEND_FAILED: Final = "This scheduled send failed: schedule its draft again, or cancel it."
_NO_SUCH: Final = "No such scheduled send."
_ID: Final = re.compile(r"[0-9]{1,18}")


@dataclass(frozen=True, slots=True, kw_only=True)
class ScheduledView:
    """A held send as a client lists it."""

    scheduled_id: str
    account: int
    ref: str
    """The draft's, as it was scheduled."""
    subject: str
    recipients: tuple[str, ...]
    """The draft's subject and addresses (To, Cc, Bcc) as it was scheduled."""
    send_at: datetime
    state: str
    """``held``; ``sending`` once the worker took it, when it can no longer be cancelled;
    ``failed`` when it ended before the gate had a send for it (``code``), or in its delivery."""
    code: str | None = None
    by: Authoriser = "user"
    """Who scheduled it: the user on the web, or an agent."""
    app: str | None = None
    """An agent's connected app: its name, its client id when it gave none. Or its API token's
    name, while it has one."""


@dataclass(frozen=True, slots=True)
class ScheduledMark:
    """What a list row shows of a held send: when it goes, or that it failed."""

    send_at: datetime
    failed: bool


@dataclass(frozen=True, slots=True)
class ScheduledMarks:
    """The user's held sends as the message list marks them: by the draft's Message-ID (its
    row) and by the account and key of the conversation it answers (that conversation's row);
    the soonest where several share one."""

    by_message_id: Mapping[str, ScheduledMark]
    by_thread: Mapping[tuple[int, str], ScheduledMark]

    def of_message(self, message_id: str | None) -> ScheduledMark | None:
        """The mark of the draft whose Message-ID is ``message_id``."""
        return None if message_id is None else self.by_message_id.get(message_id)

    def of_thread(self, key: tuple[int, str] | None) -> ScheduledMark | None:
        """The mark of the conversation keyed ``key``."""
        return None if key is None else self.by_thread.get(key)


NO_MARKS: Final = ScheduledMarks(by_message_id={}, by_thread={})


def scheduled_marks(ctx: AppContext, user_id: int) -> ScheduledMarks:
    """The user's held sends (held, being sent or failed) in the accounts the caller reaches, as
    ``ScheduledMarks``. A failed one is marked so; one held or being sent, with its time. Only a
    mark on the list: when they cannot be read, the list goes on unmarked (``NO_MARKS``), logged."""
    try:
        rows = _mark_rows(ctx, user_id)
    except Exception:
        logger.warning(
            "scheduled_marks_failed",
            exc_info=True,
            extra={"event": "scheduled_marks_failed", "user_id": user_id},
        )
        return NO_MARKS
    by_message_id: dict[str, ScheduledMark] = {}
    by_thread: dict[tuple[int, str], ScheduledMark] = {}
    # Latest first, so the soonest is written last and kept.
    for account_id, message_id, thread_key, send_at, state in rows:
        mark = ScheduledMark(send_at=send_at, failed=state == "failed")
        if message_id is not None:
            by_message_id[message_id] = mark
        if thread_key is not None:
            by_thread[(account_id, thread_key)] = mark
    return ScheduledMarks(by_message_id=by_message_id, by_thread=by_thread)


@dataclass(frozen=True, slots=True)
class ScheduledNote:
    """A held send a message of a list or a read has: its own, as the draft held (``own``), or
    a reply held in its conversation."""

    ref: str
    mark: ScheduledMark
    own: bool


def scheduled_notes(
    ctx: AppContext, user_id: int, messages: Sequence[tuple[str, int, str | None]]
) -> list[ScheduledNote]:
    """The held sends of ``messages`` (ref, account, Message-ID), in their order: a draft's own
    first, else one answering its conversation (``scheduled_marks``). Only notes, as the marks
    are: when they cannot be read, none, logged."""
    marks = scheduled_marks(ctx, user_id)
    if not marks.by_message_id and not marks.by_thread:
        return []
    known = [(account, message_id) for _, account, message_id in messages if message_id]
    keys: dict[tuple[int, str], str] = {}
    if marks.by_thread and known:
        try:
            with ctx.session_maker() as db:
                keys = message_thread_keys(db, user_id, known)
        except Exception:
            logger.warning(
                "scheduled_marks_failed",
                exc_info=True,
                extra={"event": "scheduled_marks_failed", "user_id": user_id},
            )
    notes = []
    for ref, account, message_id in messages:
        own = marks.of_message(message_id)
        if own is not None:
            notes.append(ScheduledNote(ref=ref, mark=own, own=True))
            continue
        key = None if message_id is None else keys.get((account, message_id))
        reply = marks.of_thread(None if key is None else (account, key))
        if reply is not None:
            notes.append(ScheduledNote(ref=ref, mark=reply, own=False))
    return notes


def _mark_rows(
    ctx: AppContext, user_id: int
) -> list[tuple[int, str | None, str | None, datetime, str]]:
    with ctx.session_maker() as db:
        rows = db.execute(
            select(
                ScheduledSend.account_id,
                ScheduledSend.message_id,
                ScheduledSend.thread_key,
                ScheduledSend.send_at,
                ScheduledSend.state,
            )
            .where(ScheduledSend.user_id == user_id, ctx.reach.covers(ScheduledSend.account_id))
            .order_by(ScheduledSend.send_at.desc())
        ).tuples()
        return list(rows)


def _view(db: Session, row: ScheduledSend) -> ScheduledView:
    name = None
    if row.client_id is not None:
        name = db.scalar(
            select(OAuthClient.client_name).where(OAuthClient.client_id == row.client_id)
        )
    elif row.token_id is not None:
        name = db.scalar(
            select(ApiToken.name).where(
                ApiToken.id == row.token_id, ApiToken.user_id == row.user_id
            )
        )
    return ScheduledView(
        scheduled_id=str(row.id),
        account=row.account_id,
        ref=row.ref,
        subject=row.subject,
        recipients=tuple(row.recipients),
        send_at=row.send_at,
        state=row.state,
        code=row.code,
        by="user" if row.via == "web" else "agent",
        app=name or row.client_id,
    )


def _log(event: str, user_id: int, origin: Origin, row: ScheduledSend) -> None:
    logger.info(
        event,
        extra={
            "event": event,
            "user_id": user_id,
            "via": origin.via,
            "account_id": row.account_id,
            "scheduled_id": row.id,
        },
    )


class _AlreadyScheduled(Refusal):
    """``already_scheduled``, with the draft's held send."""

    def __init__(self, existing: ScheduledView | None) -> None:
        super().__init__("conflict", "already_scheduled", ALREADY_SCHEDULED)
        self.existing = existing


def schedule_send(
    ctx: AppContext,
    user_id: int,
    ref: str,
    send_at: datetime | timedelta,
    *,
    origin: Origin = WEB,
) -> ScheduledView:
    """Hold the draft ``ref`` for the worker to send at ``send_at`` (a moment past sends at
    once; a ``timedelta``, that long after the check), as ``origin.actor``: checked now as
    ``send_draft`` checks it, an agent's against the send mode too, and again by the gate when it
    goes. ``already_scheduled`` while the draft has a held send, ``send_started`` once a send of it
    began."""
    if isinstance(send_at, datetime):
        if send_at.tzinfo is None:
            raise Refusal("invalid", "invalid_argument", "A send time needs its offset.")
        if send_at > datetime.now(UTC) + MAX_AHEAD:
            raise Refusal("invalid", "invalid_argument", TOO_FAR)
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    _writable(account)

    by: Authoriser = origin.actor

    def checked(connections: MailConnections) -> tuple[Draft, str, tuple[str, ...]]:
        ready = gate.prepare_draft(connections, account, message, accounts.write_limits)
        stored = ready.message
        to, cc, bcc = _deliverable(stored.to), _deliverable(stored.cc), _deliverable(stored.bcc)
        recipients = (*to, *cc, *bcc)
        core.check_recipient_count(recipients, accounts.write_limits.max_recipients)
        if not gate.sends_now(account, replace(stored, to=to, cc=cc, bcc=bcc), by):
            raise gate.kept_as_draft(account)
        return ready.draft, stored.subject, tuple(m.address for m in recipients)

    draft, subject, addresses = _call(
        ctx, user_id, accounts, "mail_send_checked", origin.via, account.id, checked
    )
    key = _send_key(draft)
    store = ctx.store(user_id)
    earlier = store.send_state_by_key(key)
    if earlier is not None and earlier.state in SEND_HOLDS_THE_DRAFT:
        raise Refusal("conflict", "send_started", SEND_STARTED)
    if sent_elsewhere(store, account.id, draft.compose_id) is not None:
        raise Refusal("conflict", "send_started", SEND_STARTED)
    from mailroom.worker.tasks import defer_scheduled_send

    if isinstance(send_at, timedelta):
        send_at = datetime.now(UTC) + send_at
    with ctx.session_maker() as db:
        # One that failed is done with: scheduling the draft again replaces it.
        db.execute(
            delete(ScheduledSend).where(
                ScheduledSend.user_id == user_id,
                ScheduledSend.send_key == key,
                ScheduledSend.state == "failed",
            )
        )
        row = ScheduledSend(
            user_id=user_id,
            account_id=account.id,
            ref=core.format_ref(draft.ref),
            send_key=key,
            subject=subject,
            recipients=list(addresses),
            via=origin.via,
            client_id=origin.client_id,
            grant_id=origin.grant_id,
            token_id=origin.token_id,
            message_id=draft.message_id,
            thread_key=answered_thread_key(
                db,
                user_id,
                account.id,
                [*draft.references[:1], *([draft.in_reply_to] if draft.in_reply_to else [])],
                subject,
            ),
            send_at=send_at,
            state="held",
        )
        try:
            with db.begin_nested():
                db.add(row)
                db.flush()
        except IntegrityError:
            existing = db.scalar(
                select(ScheduledSend).where(
                    ScheduledSend.user_id == user_id, ScheduledSend.send_key == key
                )
            )
            raise _AlreadyScheduled(None if existing is None else _view(db, existing)) from None
        row.job_id = defer_scheduled_send(db, scheduled_id=row.id, send_at=send_at)
        db.commit()
        _log("mail_send_scheduled", user_id, origin, row)
        return _view(db, row)


def check_send_at(send_at: datetime) -> None:
    """``invalid_argument`` unless ``send_at`` has its offset, is still to come and within
    ``MAX_AHEAD``: a time send later takes."""
    if send_at.tzinfo is None:
        raise Refusal("invalid", "invalid_argument", "A send time needs its offset.")
    now = datetime.now(UTC)
    if send_at <= now:
        raise Refusal("invalid", "invalid_argument", NOT_AHEAD)
    if send_at > now + MAX_AHEAD:
        raise Refusal("invalid", "invalid_argument", TOO_FAR)


def schedule_later(
    ctx: AppContext, user_id: int, ref: str, send_at: datetime, *, origin: Origin = WEB
) -> ScheduledView:
    """Send later: ``schedule_send`` at ``send_at``, which must still be to come."""
    check_send_at(send_at)
    return schedule_send(ctx, user_id, ref, send_at, origin=origin)


def hold_send(
    ctx: AppContext, user_id: int, ref: str, delay: timedelta, *, origin: Origin = WEB
) -> ScheduledView | None:
    """A Send of the draft ``ref`` held ``delay`` for an Undo (``schedule_send``). Asked
    again while it is held or being sent, the same held send; ``already_scheduled`` while the
    draft is held for later than that. None when a send of the draft began already or the draft
    is gone, which ``send_draft`` answers."""
    try:
        return schedule_send(ctx, user_id, ref, delay, origin=origin)
    except _AlreadyScheduled as refusal:
        held = refusal.existing
        if held is not None and held.send_at <= datetime.now(UTC) + delay:
            return held
        raise
    except Refusal as refusal:
        if refusal.code in DRAFT_GONE or refusal.code == "send_started":
            return None
        raise


def _own(
    ctx: AppContext, db: Session, user_id: int, scheduled_id: str, *, lock: bool = True
) -> ScheduledSend:
    row = None
    if _ID.fullmatch(scheduled_id):
        query = select(ScheduledSend).where(
            ScheduledSend.id == int(scheduled_id),
            ScheduledSend.user_id == user_id,
            ctx.reach.covers(ScheduledSend.account_id),
        )
        row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise _no_such()
    return row


def _no_such() -> Refusal:
    return Refusal("not_found", "not_found", _NO_SUCH, coded=True)


def cancel_scheduled(
    ctx: AppContext, user_id: int, scheduled_id: str, *, origin: Origin = WEB
) -> ScheduledView:
    """Delete the user's held send ``scheduled_id`` and its job, the draft left in Drafts; what
    it was. ``send_started`` once the worker has taken it; another user's is ``not_found``. An
    agent cancels any of the user's within its reach, and leaves an audit record."""
    from mailroom.worker.tasks import cancel_job

    with ctx.session_maker() as db:
        row = _own(ctx, db, user_id, scheduled_id)
        account_id, ref = row.account_id, row.ref
        view = None if row.state == "sending" else _view(db, row)
        if view is not None:
            if row.job_id is not None:
                cancel_job(db, row.job_id)
            db.delete(row)
            db.commit()
            _log("mail_send_unscheduled", user_id, origin, row)
    if origin.agent:
        result = "ok" if view is not None else "send_started"
        _audit(ctx, user_id, origin, "send_cancel", account_id, ref, cast("AuditResult", result))
    if view is None:
        raise Refusal("conflict", "send_started", SEND_STARTED)
    return view


def reschedule(
    ctx: AppContext, user_id: int, scheduled_id: str, send_at: datetime, *, origin: Origin = WEB
) -> ScheduledView:
    """Move the user's held send ``scheduled_id`` to ``send_at``, still to come: its job deferred
    again from then, nothing else of it changed (the gate checks it when it goes, as it would
    have). ``send_started`` once the worker has taken it, ``send_failed`` for a failed one (its
    draft is scheduled again instead); another user's is ``not_found``. An agent moves any of the
    user's within its reach, and leaves an audit record."""
    from mailroom.worker.tasks import cancel_job, defer_scheduled_send

    check_send_at(send_at)
    with ctx.session_maker() as db:
        row = _own(ctx, db, user_id, scheduled_id)
        account_id, ref, state = row.account_id, row.ref, row.state
        view = None
        if state == "held" and (row.job_id is None or cancel_job(db, row.job_id)):
            row.send_at = send_at
            row.job_id = defer_scheduled_send(db, scheduled_id=row.id, send_at=send_at)
            db.commit()
            _log("mail_send_rescheduled", user_id, origin, row)
            view = _view(db, row)
        else:
            db.rollback()
    if origin.agent:
        result = "send_failed" if state == "failed" else "send_started"
        outcome = cast("AuditResult", "ok" if view is not None else result)
        _audit(ctx, user_id, origin, "send_reschedule", account_id, ref, outcome)
    if view is not None:
        return view
    if state == "failed":
        raise Refusal("conflict", "send_failed", SEND_FAILED)
    raise Refusal("conflict", "send_started", SEND_STARTED)


def _audit(
    ctx: AppContext,
    user_id: int,
    origin: Origin,
    action: str,
    account_id: int,
    ref: str,
    result: AuditResult,
) -> None:
    draft = core.parse_ref(ref)
    AuditTrail(ctx.session_maker, user_id, origin, action).note(
        core.AuditItem(account=account_id, folder=draft.folder, uid=draft.uid, result=result)
    )


def read_scheduled(ctx: AppContext, user_id: int, scheduled_id: str) -> ScheduledView:
    """The user's held send ``scheduled_id``; ``not_found`` once it went, or was cancelled."""
    with ctx.session_maker() as db:
        return _view(db, _own(ctx, db, user_id, scheduled_id, lock=False))


def scheduled_for(ctx: AppContext, user_id: int, ref: str) -> ScheduledView | None:
    """The user's held send of the draft ``ref`` that is still to go (``held``, or ``sending``
    once the worker took it), if any: a draft opened in the composer says so, and the user's
    first change cancels it."""
    with ctx.session_maker() as db:
        row = db.scalar(
            select(ScheduledSend).where(
                ScheduledSend.user_id == user_id,
                ctx.reach.covers(ScheduledSend.account_id),
                ScheduledSend.ref == core.format_ref(core.parse_ref(ref)),
                ScheduledSend.state.in_(("held", "sending")),
            )
        )
        return None if row is None else _view(db, row)


def list_scheduled(ctx: AppContext, user_id: int) -> list[ScheduledView]:
    """The user's held sends, soonest first."""
    with ctx.session_maker() as db:
        rows = db.scalars(
            select(ScheduledSend)
            .where(ScheduledSend.user_id == user_id, ctx.reach.covers(ScheduledSend.account_id))
            .order_by(ScheduledSend.send_at, ScheduledSend.id)
        )
        return [_view(db, row) for row in rows]


def forget_scheduled(db: Session, user_id: int, account_id: int | None = None) -> None:
    """Delete the user's held sends, of ``account_id`` only when given, with their jobs, inside
    ``db``'s transaction: with the account or the user."""
    from mailroom.worker.tasks import cancel_job

    query = select(ScheduledSend).where(ScheduledSend.user_id == user_id)
    if account_id is not None:
        query = query.where(ScheduledSend.account_id == account_id)
    for row in db.scalars(query.with_for_update()):
        if row.job_id is not None:
            cancel_job(db, row.job_id)
        db.delete(row)
    db.flush()


def send_held(
    store: AccountStore,
    smtp: gate.SmtpSender,
    lease: Callable[[int], AbstractContextManager[MailConnections]],
    note: Note,
    *,
    account_id: int,
    ref: str,
    key: str,
    by: Authoriser,
    time_zone: TimeZoneName,
    resync: Callable[[int, Sequence[str]], None],
    wake: Callable[[Changes], None],
    reach: Reach,
) -> str:
    """The worker's send of a held draft at ``ref``, held with ``key``, as ``by``, within
    ``reach`` (its app's as it is now, whose ceiling the gate keeps to), on the connections
    ``lease`` gives for the accounts' revision: ``SENT``, or the code it ended with. Once a send of
    ``key`` holds the draft, that send decides and the draft is not read. Once this one is
    delivered, ``resync`` is given the folders it changed, by account (``settled_folders``), for the
    mail index, and ``wake`` what it changed for the automatic rule sets; neither may raise."""
    earlier = store.send_state_by_key(key)
    if earlier is not None and earlier.state in SEND_HOLDS_THE_DRAFT:
        return SENT if earlier.state == "sent" else "delivery_unknown"
    accounts = _Accounts(reach.within(load_accounts(store)))
    account = accounts.config(account_id)
    with lease(accounts.revision) as connections:
        deps = gate.GateDeps(
            connections=connections,
            smtp=smtp,
            send_log=store,
            limits=accounts.write_limits,
            time_zone=time_zone,
        )
        draft = core.parse_ref(ref)
        return _through_gate(deps, store, accounts, account, draft, key, note, by, resync, wake)


def _through_gate(
    deps: gate.GateDeps,
    store: AccountStore,
    accounts: _Accounts,
    account: AccountConfig,
    ref: MessageRef,
    key: str,
    note: Note,
    by: Authoriser,
    resync: Callable[[int, Sequence[str]], None],
    wake: Callable[[Changes], None],
) -> str:
    try:
        ready = gate.prepare_draft(deps.connections, account, ref, deps.limits)
        ready = replace(ready, draft=within_reach(accounts, ready.draft))
        _deliverable((*ready.message.to, *ready.message.cc, *ready.message.bcc))
    except (core.MailError, Refusal) as error:
        return error.code
    if _send_key(ready.draft) != key:
        return "stale_reference"
    elsewhere = sent_elsewhere(store, account.id, ready.draft.compose_id)
    if elsewhere is not None:
        return SENT if elsewhere.state == "sent" else "delivery_unknown"
    try:
        admitted = gate.admit(
            deps, account, ready.message, note, by=by, prepared=ready.prepared, key=key
        )
    except core.MailError as error:
        return error.code
    if isinstance(admitted, gate.Earlier):
        return SENT if admitted.send.state == "sent" else "delivery_unknown"
    if isinstance(admitted, gate.Drafted):  # a stored draft is refused, not drafted again
        return "invalid_argument"

    def settle(filed: bool) -> tuple[gate.SendNote, ...]:
        try:
            return gate.settle_draft(deps.connections, ready.draft, note, filed=filed)
        except Exception as error:
            logger.warning(
                "mail_send_not_settled",
                extra={"event": "mail_send_not_settled", "error_type": type(error).__name__},
            )
            return draft_unsettled(ready.draft, filed)

    delivered = deliver_admitted(
        deps, admitted, note, file=lambda sent: gate.file_sent(deps, sent, note), settle=settle
    )
    if delivered.state != "sent":
        return delivered.code
    draft = ready.draft
    sent_in = _special_path(deps.connections, account.id, "sent")
    changed = settled_folders(account.id, sent_in, (draft.ref, draft.answers, draft.forwards))
    for account_id, path in changed:
        resync(account_id, [path])
    wake(sent_changes(account.id, sent_in, draft.answers, delivered))
    return SENT
