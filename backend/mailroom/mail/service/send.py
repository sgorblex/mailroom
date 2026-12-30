"""Sends: a draft's, admitted in the request and delivered on a ``SendRunner`` thread, and an
agent's direct send, reply and forward (``Dispatched``).

A send has two halves. ``send_draft`` admits it under the pool's deadline, in the request; delivery
runs on a ``SendRunner`` thread, past the end of the request, and writes its outcome to the send's
row. From the moment the server has taken the message nothing can make that a failure: filing it,
removing its draft and marking what it answered are later calls, each of which at worst sets
``filed`` to false or adds a note. A draft that did not reach Sent stays where it is: it is the only
copy the account has. Once delivered, the folders the send changed are synced again into the mail
index (``index_writes.resync``): Sent, the draft and what it answers or forwards.

An agent's direct send (``send_message``, ``send_reply``, ``send_forward``) goes the same way, by
``agent``, without a key: its Message-ID is fresh, so a repeat is a second message. Where the send
mode only drafts it, the gate saves a draft and the answer says so (``Dispatched``). One to send
later is saved as a draft and held for then, as send later holds the user's.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Final, cast

from mailroom.accounts.store import AccountNotFound, load_accounts
from mailroom.audit import WEB, AuditTrail, Origin
from mailroom.errors import Refusal, mail_refusal
from mailroom.filters import changes
from mailroom.mail import signatures
from mailroom.mail.connections import PASSWORD_MISSING_TEXT, PasswordMissing, login_secret
from mailroom.mail.index import writes as index_writes
from mailroom.mail.service._shared import (
    _Accounts,
    _accounts,
    _call,
    _find_special_path,
    _message_ref,
    _ref_accounts,
    _run,
    _Stoppable,
    _usable,
    unknown_account,
    unknown_message,
)
from mailroom.mail.service.compose import (
    _TYPE_HERE,
    DRAFT_GONE,
    KeptPart,
    SendView,
    _as_refusals,
    _attachment_sources,
    _compose_key,
    _deliverable,
    _holding_send,
    _refuse_held,
    _send_key,
    _send_view,
    _subject_cut,
    _writable,
    sent_elsewhere,
    within_reach,
)
from mailroom_core import mail as core
from mailroom_core import send as gate
from mailroom_core.mail import MESSAGES, MailError

if TYPE_CHECKING:
    import ssl
    from collections.abc import Callable, Iterable, Sequence
    from datetime import datetime

    from mailroom.context import AppContext
    from mailroom.mail.sends import SendRunner
    from mailroom.mail.service.scheduled import ScheduledView
    from mailroom.mail.signatures import Choice
    from mailroom_core.config import AccountConfig
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.mail import (
        Answer,
        AttachmentSource,
        Authoriser,
        Draft,
        Mailbox,
        MailConnections,
        MessageInput,
        MessageRef,
        Note,
        OutgoingAttachment,
    )
    from mailroom_core.net import InternalHosts
    from mailroom_core.send import Transfer
    from mailroom_core.store import AccountStore, Json, SendState

logger = logging.getLogger(__name__)

NOT_FILED: Final = "Sent, but not filed in Sent."
_SEND_ID: Final = re.compile(r"[0-9]{1,18}")
"""What fits the column: anything else names no send."""


@dataclass(frozen=True, slots=True)
class _Outgoing:
    """What a send takes to ``gate.admit``, and what is left once the server has it."""

    message: MessageInput
    prepared: gate.Prepared | None
    key: str | None
    after: Callable[[MailConnections, bool], tuple[gate.SendNote, ...]]
    """Marking what it answered, removing its draft, given whether it was filed: the notes of
    what failed."""
    unsettled: Callable[[bool], tuple[gate.SendNote, ...]]
    """The notes for when ``after`` did not run at all, given the same."""
    changes: tuple[MessageRef | None, ...] = ()
    """What ``after`` changes: the draft it removes, what it answers or forwards."""
    answers: MessageRef | None = None
    """What ``after`` marks answered."""


def _sending(ctx: AppContext, user_id: int, origin: Origin) -> AuditTrail:
    """A send's audit trail: admission, delivery, filing and settling are all ``send``."""
    return AuditTrail(ctx.session_maker, user_id, origin, "send")


def _runner(ctx: AppContext) -> SendRunner:
    if ctx.send_runner is None:
        msg = "The mail layer is off: nothing that sends mail is served."
        raise RuntimeError(msg)
    return ctx.send_runner


def smtp_sender(
    store: AccountStore,
    subkey: SecretsSubkey | None,
    ssl_context: ssl.SSLContext,
    internal_hosts: InternalHosts,
) -> gate.SmtpSender:
    """The SMTP sender for the store user's accounts, as they stand at each send."""

    def account(account_id: int) -> AccountConfig | None:
        try:
            return load_accounts(store).account(account_id)
        except AccountNotFound:
            return None

    def secret(account_id: int) -> str:
        # Before anything is sent: a send whose account cannot log in any more failed, it did
        # not perhaps go.
        try:
            return login_secret(store, subkey, account_id)
        except PasswordMissing:
            raise MailError("auth_failed", PASSWORD_MISSING_TEXT) from None

    return gate.SmtpSender(account, secret, ssl_context=ssl_context, internal=internal_hosts)


def _smtp(ctx: AppContext, user_id: int) -> gate.SmtpSender:
    return smtp_sender(ctx.store(user_id), ctx.subkey, ctx.ssl_context, ctx.internal_hosts)


def sent_result(sent: gate.SentMessage, filed: bool, notes: Sequence[gate.SendNote]) -> Json:
    """A delivered send's final result, once it was filed (or not) and settled."""
    texts = tuple(note.text for note in notes)
    return {
        "rejected": [*sent.rejected],
        "filed": filed,
        "notes": [*texts] if filed else [NOT_FILED, *texts],
        "note_codes": [note.code for note in notes],
    }


@dataclass(frozen=True, slots=True)
class Delivery:
    """How an admitted send ended: ``sent`` (code ``ok``), or ``failed`` or ``unknown`` with
    deliver's code."""

    state: SendState
    code: str
    filed: bool | None = None
    rejected: int = 0
    notes: tuple[gate.SendNote, ...] = ()
    """What failed in settling it."""


def settled_folders(
    account_id: int, sent_in: str | None, changed: Iterable[MessageRef | None]
) -> list[tuple[int, str]]:
    """The folders a delivered send changed, each with its account, for the mail index to sync
    again: the account's Sent (``sent_in``, None when it could not be found), and those of
    ``changed`` (the draft sent, what it answers or forwards, maybe in another account)."""
    folders = {(ref.account, ref.folder) for ref in changed if ref is not None}
    return sorted(folders | ({(account_id, sent_in)} if sent_in is not None else set()))


def sent_changes(
    account_id: int, sent_in: str | None, answers: MessageRef | None, delivered: Delivery
) -> changes.Changes:
    """What a delivered send changed for the automatic rule sets: its copy in Sent, once filed,
    and the mark on what it ``answers``, unless that failed."""
    marked = gate.ORIGINAL_NOT_MARKED not in delivered.notes
    return changes.sent(
        account_id, sent_in if delivered.filed else None, answers if marked else None
    )


def deliver_admitted(
    deps: gate.GateDeps,
    admitted: gate.Admitted,
    note: Note,
    *,
    file: Callable[[gate.SentMessage], bool],
    settle: Callable[[bool], Sequence[gate.SendNote]],
    transfer: Transfer | None = None,
) -> Delivery:
    """Deliver an admitted send, and only then file it (``file``, whether it was) and settle what
    it leaves (``settle``, given that: the notes of what failed), both of which never raise, and
    write its result. ``gate.deliver`` writes down how a failed delivery went."""
    try:
        sent = gate.deliver(deps, admitted, note, transfer)
    except MailError as error:
        return Delivery("unknown" if error.code == "delivery_unknown" else "failed", error.code)
    except Exception as error:
        logger.warning(
            "mail_send_broke",
            extra={"event": "mail_send_broke", "error_type": type(error).__name__},
        )
        return Delivery("unknown", "delivery_unknown")
    filed = file(sent)
    notes = settle(filed)
    try:
        deps.send_log.finish_send(admitted.send, "sent", sent_result(sent, filed, notes))
    except Exception as error:
        logger.warning(
            "mail_send_result_lost",
            extra={"event": "mail_send_result_lost", "error_type": type(error).__name__},
        )
    return Delivery("sent", "ok", filed=filed, rejected=len(sent.rejected), notes=tuple(notes))


def _after_delivery[T](
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    event: str,
    used: Sequence[int],
    work: Callable[[MailConnections], T],
    fallback: T,
    *,
    longer: float = 0.0,
) -> T:
    """One step after the server took a message, as its own call: cut at the deadline
    (``longer`` seconds past the pool's), refused by the gates, or broken, it comes back
    ``fallback``, which only ever words what did not happen. The message has gone whatever
    happens here."""
    stop = threading.Event()
    try:
        return _run(
            ctx,
            user_id,
            accounts,
            event,
            used,
            lambda connections: work(cast("MailConnections", _Stoppable(connections, stop))),
            on_deadline=stop.set,
            deadline=ctx.mail_pool.deadline_seconds + longer,
        )
    except Refusal as refusal:
        logger.warning(event, extra={"event": event, "user_id": user_id, "code": refusal.code})
        return fallback


def _run_send(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    origin: Origin,
    deps: gate.GateDeps,
    admitted: gate.Admitted,
    outgoing: _Outgoing,
    transfer: Transfer,
) -> None:
    """A send's thread: ``deliver_admitted``, filing and settling each as its own call, then the
    mail index brought in step with what they changed, and the automatic rule sets it concerns woken
    (``mailroom.filters.changes``)."""
    started = time.monotonic()
    account_id = admitted.account.id
    trail = _sending(ctx, user_id, origin)
    delivered = deliver_admitted(
        deps,
        admitted,
        trail.note,
        file=lambda sent: _after_delivery(
            ctx,
            user_id,
            accounts,
            "mail_send_not_filed",
            [account_id],
            lambda connections: gate.file_sent(
                replace(deps, connections=connections), sent, trail.note
            ),
            False,
            longer=gate.SERVER_COPY_WAIT if gate.server_may_file(admitted.account) else 0.0,
        ),
        settle=lambda filed: _after_delivery(
            ctx,
            user_id,
            accounts,
            "mail_send_not_settled",
            sorted({account_id, *(ref.account for ref in outgoing.changes if ref is not None)}),
            lambda connections: outgoing.after(connections, filed),
            outgoing.unsettled(filed),
        ),
        transfer=transfer,
    )
    if delivered.state == "sent":
        sent_in = _find_special_path(ctx, user_id, accounts, account_id, "sent")
        for account, path in settled_folders(account_id, sent_in, outgoing.changes):
            index_writes.resync(ctx.session_maker, user_id, account, [path])
        changed = sent_changes(account_id, sent_in, outgoing.answers, delivered)
        changes.wake_after(ctx.session_maker, user_id, changed)
    logger.info(
        "mail_send_finished",
        extra={
            "event": "mail_send_finished",
            "user_id": user_id,
            "via": origin.via,
            "account_id": account_id,
            "send_id": admitted.send.id,
            "state": delivered.state,
            "outcome": delivered.code,
            "filed": delivered.filed,
            "recipient_count": len(admitted.composed.envelope.recipients),
            "rejected_count": delivered.rejected,
            "duration_ms": round((time.monotonic() - started) * 1000),
        },
    )


def _admit(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    account: AccountConfig,
    origin: Origin,
    outgoing: Callable[[MailConnections], _Outgoing],
    *,
    by: Authoriser,
    confirm_resend: bool,
    on: Sequence[int] | None = None,
) -> SendView | gate.Drafted:
    """Takes a send to the gate under the pool's deadline, and on to the runner: a place first,
    so that ``busy`` comes before anything is claimed. The running send is started inside the
    pool's call, so an admission that outlives its caller's deadline cannot leave a claimed send
    with nobody to run it. That admission is not stopped either: past the deadline it can still
    claim and start the send, so a ``timeout`` refusal does not mean nothing went out. An own
    draft's key guards a retry only while the draft exists, and the send removes the draft, so a
    caller must treat that refusal as not confirmed."""
    if ctx.origin.agent:
        by = "agent"  # whatever the front end said: an agent is never taken for the user
    zone = ctx.time_zone(user_id)
    with _as_refusals():
        slot = _runner(ctx).reserve(user_id)
    stop = threading.Event()
    limits = accounts.write_limits

    def admission(connections: MailConnections) -> SendView | gate.Drafted:
        guarded = cast("MailConnections", _Stoppable(connections, stop))
        request = outgoing(guarded)
        if stop.is_set():
            raise MailError("timeout")
        deps = gate.GateDeps(
            connections=guarded,
            smtp=_smtp(ctx, user_id),
            send_log=ctx.store(user_id),
            limits=limits,
            time_zone=zone,
        )
        admitted = gate.admit(
            deps,
            account,
            request.message,
            _sending(ctx, user_id, origin).note,
            by=by,
            prepared=request.prepared,
            key=request.key,
            confirm_resend=confirm_resend,
        )
        if isinstance(admitted, gate.Admitted):
            slot.start(partial(_run_send, ctx, user_id, accounts, origin, deps, admitted, request))
            return _send_view(admitted.send)
        if isinstance(admitted, gate.Earlier):
            return _send_view(admitted.send)
        return admitted

    try:
        return _call(
            ctx,
            user_id,
            accounts,
            "mail_send_requested",
            origin.via,
            account.id,
            admission,
            on=on,
            on_deadline=stop.set,
        )
    finally:
        slot.release()


def draft_unsettled(draft: Draft, filed: bool) -> tuple[gate.SendNote, ...]:
    """What ``gate.settle_draft`` would have reported had none of it worked."""
    answered = () if draft.answers is None else (gate.ORIGINAL_NOT_MARKED,)
    forwarded = () if draft.forwards is None else (gate.ORIGINAL_NOT_MARKED_FORWARDED,)
    return (*answered, *forwarded, gate.DRAFT_NOT_REMOVED if filed else gate.DRAFT_KEPT)


def send_holds(ctx: AppContext, user_id: int, ref: str) -> bool:
    """Whether a send holds the draft written elsewhere at ``ref``, there or not by now; False
    for one beyond the caller's reach."""
    message = core.parse_ref(ref)
    if not ctx.reach.includes(message.account):
        return False
    return _holding_send(ctx, user_id, message) is not None


def _send_of_gone_draft(
    ctx: AppContext, user_id: int, ref: MessageRef, *, confirm_resend: bool
) -> SendView | None:
    """What a retry for a draft that is gone reaches: the send of one written elsewhere, whose key
    needs only its ref. None when that leaves nothing to answer, ``confirm_resend`` included: the
    user has said to send again, and there is no draft to send."""
    send = _holding_send(ctx, user_id, ref)
    if send is None or (send.state == "unknown" and confirm_resend):
        return None
    if send.state == "unknown":
        raise mail_refusal("delivery_unknown", MESSAGES["delivery_unknown"])
    return _send_view(send)


def send_draft(
    ctx: AppContext,
    user_id: int,
    ref: str,
    *,
    by: Authoriser,
    confirm_resend: bool = False,
    origin: Origin = WEB,
) -> SendView:
    """Sends the draft ``ref`` as it is stored, and answers once it is admitted: ``sending``
    (follow it with ``read_send``), or ``sent`` when this draft was delivered before. Its key is
    claimed once, so asking twice delivers once. ``delivery_unknown`` when an earlier attempt
    may have gone out, unless ``confirm_resend`` says the user knows; ``draft_not_editable`` when
    the same draft went out from another account (``sent_elsewhere``); ``by`` an agent, a send
    mode that would only draft it again is refused (``gate.admit``)."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    _writable(account)

    def stored(connections: MailConnections) -> _Outgoing:
        ready = gate.prepare_draft(connections, account, message, accounts.write_limits)
        ready = replace(ready, draft=within_reach(accounts, ready.draft))
        _deliverable((*ready.message.to, *ready.message.cc, *ready.message.bcc))
        elsewhere = sent_elsewhere(ctx.store(user_id), account.id, ready.draft.compose_id)
        if elsewhere is not None and elsewhere.state == "unknown":
            if not confirm_resend:
                raise MailError("delivery_unknown")
        else:
            _refuse_held(elsewhere)
        return _Outgoing(
            ready.message,
            ready.prepared,
            _send_key(ready.draft),
            lambda settling, filed: gate.settle_draft(
                settling, ready.draft, _sending(ctx, user_id, origin).note, filed=filed
            ),
            partial(draft_unsettled, ready.draft),
            (ready.draft.ref, ready.draft.answers, ready.draft.forwards),
            ready.draft.answers,
        )

    try:
        started = _admit(
            ctx, user_id, accounts, account, origin, stored, by=by, confirm_resend=confirm_resend
        )
    except Refusal as refusal:
        if refusal.code not in DRAFT_GONE:
            raise
        earlier = _send_of_gone_draft(ctx, user_id, message, confirm_resend=confirm_resend)
        if earlier is None:
            raise
        return earlier
    if isinstance(started, gate.Drafted):  # a stored draft is refused, not drafted again
        raise mail_refusal("invalid_argument", MESSAGES["invalid_argument"])
    return started


@dataclass(frozen=True, slots=True)
class TrialSend:
    """A test of a draft on its way (``send``, followed with ``read_send``) to ``to``."""

    send: SendView
    to: str


def send_test(
    ctx: AppContext, user_id: int, ref: str, test_id: str, *, origin: Origin = WEB
) -> TrialSend:
    """Sends the draft ``ref`` as a test (``gate.prepare_test``): through the gate as the user,
    to the account's default identity, the draft left as it is. Its key is the client's
    ``test_id``, one per click: a retry of that click answers the send it made, while another
    click is another test. Delivered, it is filed in Sent as any send is."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    _writable(account)

    def test(connections: MailConnections) -> _Outgoing:
        ready = gate.prepare_test(connections, account, message, accounts.write_limits)
        return _Outgoing(
            ready.message,
            ready.prepared,
            f"test/{account.id}/{test_id}",
            lambda _c, _filed: (),
            lambda _filed: (),
        )

    started = _admit(ctx, user_id, accounts, account, origin, test, by="user", confirm_resend=False)
    if isinstance(started, gate.Drafted):  # a stored draft is refused, not drafted again
        raise mail_refusal("invalid_argument", MESSAGES["invalid_argument"])
    return TrialSend(started, core.from_identity(account).address)


def read_send(ctx: AppContext, user_id: int, send_id: str) -> SendView:
    """The user's send ``send_id``. Another user's reads as one that does not exist."""
    send = None
    if _SEND_ID.fullmatch(send_id):
        send = ctx.store(user_id).send_state(int(send_id))
    if send is None or not ctx.reach.includes(send.account):
        raise unknown_message()
    return _send_view(send)


def read_compose_send(ctx: AppContext, user_id: int, account_id: int, compose_id: str) -> SendView:
    """The send of the draft saved under ``compose_id`` in the user's ``account_id``, its key's,
    which outlives the draft a delivery removes: how a held send is followed once its row has
    gone. ``not_found`` without one."""
    if not _accounts(ctx, user_id).has(account_id):
        raise unknown_account()
    send = ctx.store(user_id).send_state_by_key(_compose_key(account_id, compose_id))
    if send is None:
        raise unknown_message()
    return _send_view(send)


@dataclass(frozen=True, slots=True, kw_only=True)
class Dispatched:
    """What an agent's direct send came to: ``send`` (follow it with ``read_send``) when the gate
    let it go, else it was saved as a draft (``draft``, None when it could not be read back). One
    to send later is saved as a draft, then ``held`` there for then, when the send mode lets it
    go; ``not_held`` says why a draft the send mode would let go was not held."""

    account: int
    send_mode: str
    message: MessageInput
    """As it goes out or was drafted, from and every recipient included."""
    send: SendView | None = None
    draft: MessageRef | None = None
    held: ScheduledView | None = None
    not_held: str | None = None


def _dispatch(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    account: AccountConfig,
    origin: Origin,
    build: Callable[[MailConnections], _Outgoing],
    *,
    on: Sequence[int],
    send_at: datetime | None = None,
) -> Dispatched:
    """An agent's message to the gate. It has no key and a fresh Message-ID, so a repeat is a
    second message: a retry is the caller's to avoid. Where the send mode only drafts it, the
    gate saves it in Drafts. With ``send_at``, ``_dispatch_later``."""
    if send_at is not None:
        return _dispatch_later(ctx, user_id, accounts, account, origin, build, on, send_at)
    built: list[MessageInput] = []

    def outgoing(connections: MailConnections) -> _Outgoing:
        request = build(connections)
        built.append(request.message)
        return request

    started = _admit(
        ctx, user_id, accounts, account, origin, outgoing, by="agent", confirm_resend=False, on=on
    )
    [message] = built
    if isinstance(started, gate.Drafted):
        if started.ref is not None:
            index_writes.resync(ctx.session_maker, user_id, account.id, [started.ref.folder])
        return Dispatched(
            account=account.id, send_mode=account.send_mode, message=message, draft=started.ref
        )
    return Dispatched(
        account=account.id, send_mode=account.send_mode, message=message, send=started
    )


def _dispatch_later(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    account: AccountConfig,
    origin: Origin,
    build: Callable[[MailConnections], _Outgoing],
    on: Sequence[int],
    send_at: datetime,
) -> Dispatched:
    """An agent's message to send at ``send_at``: saved in Drafts whatever the send mode, then
    held there for then as send later holds a draft, when the send mode would let it go now.
    The draft keeps what it answers or forwards, which its send marks as this one would have."""
    from mailroom.mail.service.scheduled import check_send_at, schedule_later

    check_send_at(send_at)

    def drafted(connections: MailConnections) -> tuple[MessageInput, gate.Drafted, bool]:
        message = build(connections).message
        note = _sending(ctx, user_id, origin).note
        kept = gate.keep_draft(
            connections, account, message, note, accounts.write_limits, by="agent"
        )
        return message, kept, gate.sends_now(account, message, "agent")

    message, kept, goes = _call(
        ctx, user_id, accounts, "mail_send_drafted", origin.via, account.id, drafted, on=on
    )
    if kept.ref is not None:
        index_writes.resync(ctx.session_maker, user_id, account.id, [kept.ref.folder])
    answer = Dispatched(
        account=account.id, send_mode=account.send_mode, message=message, draft=kept.ref
    )
    if kept.ref is None or not goes:
        return answer
    try:
        held = schedule_later(ctx, user_id, core.format_ref(kept.ref), send_at, origin=origin)
    except Refusal as refusal:
        return replace(answer, not_held=refusal.message)
    return replace(answer, held=held)


def _written(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    account_id: int,
    refs: Sequence[str],
) -> tuple[AccountConfig, list[int]]:
    """The account that writes, once it may (not ``off``) and every ref is the user's."""
    if not accounts.has(account_id):
        raise unknown_account()
    _usable(ctx, user_id, accounts, account_id)
    used = _ref_accounts(ctx, user_id, accounts, refs)
    account = accounts.config(account_id)
    _writable(account)
    return account, sorted({account_id, *used})


def _plain(
    request: Callable[[MailConnections], MessageInput],
) -> Callable[[MailConnections], _Outgoing]:
    """``request`` as a message with nothing to do once it is delivered."""

    def build(connections: MailConnections) -> _Outgoing:
        return _Outgoing(
            request(connections), None, None, lambda _connections, _filed: (), lambda _filed: ()
        )

    return build


def _signatures(
    ctx: AppContext, user_id: int, account_id: int, choice: Choice
) -> dict[str, signatures.Signature]:
    """``signatures.signatures_chosen`` in a session of its own."""
    with ctx.session_maker() as db:
        return signatures.signatures_chosen(db, user_id, account_id, choice)


def _above(html: str | None, original: str | None) -> str | None:
    """An agent's HTML with the original quoted or forwarded below it, parted as a prefill parts
    them, so a reply sent and one drafted read the same; None without HTML. ``invalid_argument``
    when the two together pass the HTML cap, past which the text part would lose the original."""
    if html is None or original is None:
        return html
    joined = f"{html}{_TYPE_HERE}{original}"
    core.check_fields(html=joined)
    return joined


def _files(
    connections: MailConnections,
    sources: Sequence[AttachmentSource],
    uploads: Sequence[OutgoingAttachment],
    cap: int,
) -> tuple[OutgoingAttachment, ...]:
    """What a message attaches: the parts ``sources`` name, then the ``uploads``, together within
    ``cap`` bytes, and with uploads within the number of files a message may have too."""
    sizes = [len(upload.content) for upload in uploads]
    if uploads:
        core.check_uploads([*sizes, *(0 for source in sources if not source.inline)], cap)
    return (*core.attachments_from(connections, sources, cap, used=sum(sizes)), *uploads)


def send_message(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    *,
    sender: str | None = None,
    to: Sequence[Mailbox] = (),
    cc: Sequence[Mailbox] = (),
    bcc: Sequence[Mailbox] = (),
    subject: str,
    text: str,
    html: str | None = None,
    attachments: Sequence[KeptPart] = (),
    uploads: Sequence[OutgoingAttachment] = (),
    signature: Choice = True,
    ask_receipt: bool = False,
    origin: Origin,
    send_at: datetime | None = None,
) -> Dispatched:
    """A new message from an agent, as far as the account's send mode lets it. ``attachments``
    are parts of existing messages, ``uploads`` new files; with ``html``, ``text`` is derived from
    it. The identity's signature goes below the text, as ``signature`` chooses it.
    ``ask_receipt`` asks whoever gets it for a read receipt."""
    accounts = _accounts(ctx, user_id)
    account, used = _written(ctx, user_id, accounts, account_id, [kept.ref for kept in attachments])
    with _as_refusals():
        core.check_fields(to=to, cc=cc, bcc=bcc, subject=subject, text=text, html=html or "")
    recipients = _deliverable(to), _deliverable(cc), _deliverable(bcc)
    limits = accounts.write_limits
    sources = _attachment_sources(attachments)
    with _as_refusals():
        from_ = core.from_identity(account, sender)
    signed = signatures.chosen_for(
        _signatures(ctx, user_id, account.id, signature), from_.address, signature
    )

    def message(connections: MailConnections) -> MessageInput:
        files = _files(connections, sources, uploads, core.attachment_cap(limits))
        return core.MessageInput(
            sender=from_,
            to=recipients[0],
            cc=recipients[1],
            bcc=recipients[2],
            subject=subject,
            text=signatures.signed_text(text, signed),
            html=signatures.signed_html(html, signed),
            attachments=files,
            asks_receipt=ask_receipt,
        )

    return _dispatch(
        ctx, user_id, accounts, account, origin, _plain(message), on=used, send_at=send_at
    )


def send_reply(
    ctx: AppContext,
    user_id: int,
    ref: str,
    *,
    text: str,
    html: str | None = None,
    reply_all: bool = False,
    sender: str | None = None,
    cc: Sequence[Mailbox] = (),
    bcc: Sequence[Mailbox] = (),
    attachments: Sequence[KeptPart] = (),
    uploads: Sequence[OutgoingAttachment] = (),
    quote: bool = True,
    signature: Choice = True,
    ask_receipt: bool = False,
    origin: Origin,
    send_at: datetime | None = None,
) -> Dispatched:
    """A reply from an agent: threaded, to the original's Reply-To or sender (everyone with
    ``reply_all``) and ``cc``, from the identity it was sent to, with the signature of it that
    ``signature`` chooses, quoting it (in HTML with ``html``). It marks the original
    ``\\Answered`` once delivered."""
    accounts = _accounts(ctx, user_id)
    original_ref = _message_ref(ctx, user_id, accounts, ref)
    account, used = _written(
        ctx, user_id, accounts, original_ref.account, [ref, *(kept.ref for kept in attachments)]
    )
    with _as_refusals():
        core.check_fields(cc=cc, bcc=bcc, text=text, html=html or "")
    extra_cc, extra_bcc = _deliverable(cc), _deliverable(bcc)
    limits = accounts.write_limits
    sources = _attachment_sources(attachments)
    zone = ctx.time_zone(user_id)
    chosen = _signatures(ctx, user_id, account.id, signature)

    def build(connections: MailConnections) -> _Outgoing:
        original = core.original_message(
            connections, original_ref, with_html=html is not None and quote
        )
        answered = core.reply_recipients(original, account, reply_all=reply_all)
        thread = core.threading(original)
        files = _files(connections, sources, uploads, core.attachment_cap(limits))
        from_ = core.from_identity(account, sender, original.addressed)
        signed = signatures.chosen_for(chosen, from_.address, signature)
        body = signatures.signed_text(text, signed)
        message = core.MessageInput(
            sender=from_,
            to=_deliverable(answered.to),
            cc=_deliverable((*answered.cc, *extra_cc)),
            bcc=extra_bcc,
            subject=_subject_cut(core.reply_subject(original.subject)),
            text=f"{body}\n\n{core.quoted_original(original, zone)}" if quote else body,
            html=_above(
                signatures.signed_html(html, signed),
                core.quoted_original_html(original, zone) if quote else None,
            ),
            answers=ref,
            in_reply_to=thread.in_reply_to,
            references=thread.references,
            attachments=files,
            asks_receipt=ask_receipt,
        )

        def mark(settling: MailConnections, _filed: bool) -> tuple[gate.SendNote, ...]:
            note = gate.mark_original(settling, original_ref, _sending(ctx, user_id, origin).note)
            return () if note is None else (note,)

        return _Outgoing(
            message,
            None,
            None,
            mark,
            lambda _filed: (gate.ORIGINAL_NOT_MARKED,),
            (original_ref,),
            original_ref,
        )

    return _dispatch(ctx, user_id, accounts, account, origin, build, on=used, send_at=send_at)


def _invite_answer(
    ctx: AppContext,
    user_id: int,
    ref: str,
    answer: Answer,
    comment: str,
    origin: Origin,
    key: Callable[[int], str] | None = None,
) -> tuple[_Accounts, AccountConfig, Callable[[MailConnections], _Outgoing]]:
    """The answer to the invitation in the message ``ref``, for ``_admit`` or ``_dispatch``, with
    what they take beside it: it marks the message ``\\Answered`` once delivered, as a reply
    does. ``key`` makes the send's key from its account."""
    accounts = _accounts(ctx, user_id)
    original_ref = _message_ref(ctx, user_id, accounts, ref)
    account, _used = _written(ctx, user_id, accounts, original_ref.account, [ref])

    def build(connections: MailConnections) -> _Outgoing:
        invite = core.read_invite(connections, original_ref)
        original = core.original_message(connections, original_ref)
        message = core.invite_answer(account, original, invite, answer, comment=comment)

        def mark(settling: MailConnections, _filed: bool) -> tuple[gate.SendNote, ...]:
            note = gate.mark_original(settling, original_ref, _sending(ctx, user_id, origin).note)
            return () if note is None else (note,)

        return _Outgoing(
            replace(message, subject=_subject_cut(message.subject), answers=ref),
            None,
            None if key is None else key(account.id),
            mark,
            lambda _filed: (gate.ORIGINAL_NOT_MARKED,),
            (original_ref,),
            original_ref,
        )

    return accounts, account, build


def answer_invite(
    ctx: AppContext, user_id: int, ref: str, answer: Answer, answer_id: str, *, origin: Origin = WEB
) -> SendView:
    """Sends the user's ``answer`` to the invitation in the message ``ref`` to its organizer,
    through the gate, and answers once it is admitted (follow it with ``read_send``). Its key is
    the client's ``answer_id``, one per click: a retry of that click answers the send it made,
    while another click, the same answer or another, is another message."""
    accounts, account, build = _invite_answer(
        ctx, user_id, ref, answer, "", origin, lambda account_id: f"invite/{account_id}/{answer_id}"
    )
    started = _admit(
        ctx, user_id, accounts, account, origin, build, by="user", confirm_resend=False
    )
    if isinstance(started, gate.Drafted):  # the user's own send is never only drafted
        raise mail_refusal("invalid_argument", MESSAGES["invalid_argument"])
    return started


def send_invite_answer(
    ctx: AppContext, user_id: int, ref: str, answer: Answer, *, comment: str = "", origin: Origin
) -> Dispatched:
    """An agent's ``answer`` to the invitation in the message ``ref``, with a ``comment`` for the
    organizer, as far as the account's send mode lets it."""
    accounts, account, build = _invite_answer(ctx, user_id, ref, answer, comment, origin)
    return _dispatch(ctx, user_id, accounts, account, origin, build, on=[account.id])


def send_forward(
    ctx: AppContext,
    user_id: int,
    ref: str,
    *,
    to: Sequence[Mailbox],
    cc: Sequence[Mailbox] = (),
    bcc: Sequence[Mailbox] = (),
    text: str | None = None,
    html: str | None = None,
    sender: str | None = None,
    include_attachments: bool = True,
    attachments: Sequence[KeptPart] = (),
    uploads: Sequence[OutgoingAttachment] = (),
    signature: Choice = True,
    ask_receipt: bool = False,
    origin: Origin,
    send_at: datetime | None = None,
) -> Dispatched:
    """A forward from an agent: the original inline, its attachments too by default, then
    ``attachments`` and ``uploads`` as ``send_message`` takes them, an optional note above it, and
    the identity's signature above it, as ``signature`` chooses it. With ``html`` the note is
    HTML and so is the original, its inline images carried. It marks the original ``$Forwarded``
    once delivered, where keywords are kept."""
    accounts = _accounts(ctx, user_id)
    original_ref = _message_ref(ctx, user_id, accounts, ref)
    account, used = _written(
        ctx, user_id, accounts, original_ref.account, [ref, *(kept.ref for kept in attachments)]
    )
    with _as_refusals():
        core.check_fields(to=to, cc=cc, bcc=bcc, text=text or "", html=html or "")
    recipients = _deliverable(to), _deliverable(cc), _deliverable(bcc)
    limits = accounts.write_limits
    zone = ctx.time_zone(user_id)
    chosen = _signatures(ctx, user_id, account.id, signature)

    def build(connections: MailConnections) -> _Outgoing:
        original = core.original_message(connections, original_ref, with_html=html is not None)
        forwarded = core.forwarded_original(original, zone)
        from_ = core.from_identity(account, sender, original.addressed)
        signed = signatures.chosen_for(chosen, from_.address, signature)
        note = signatures.signed_text(text or "", signed)
        sources = (
            [core.AttachmentSource(original_ref, part.part) for part in original.attachments]
            if include_attachments
            else []
        )
        sources += _attachment_sources(attachments)
        if html is not None:
            sources += [
                core.AttachmentSource(original_ref, part.info.part, inline=True)
                for part in original.inline
            ]
        message = core.MessageInput(
            sender=from_,
            to=recipients[0],
            cc=recipients[1],
            bcc=recipients[2],
            subject=_subject_cut(core.forward_subject(original.subject)),
            text=f"{note}\n\n{forwarded}" if note else forwarded,
            html=_above(
                signatures.signed_html(html, signed), core.forwarded_original_html(original, zone)
            ),
            forwards=ref,
            attachments=_files(connections, sources, uploads, core.attachment_cap(limits)),
            asks_receipt=ask_receipt,
        )

        def mark(settling: MailConnections, _filed: bool) -> tuple[gate.SendNote, ...]:
            note = gate.mark_original(
                settling, original_ref, _sending(ctx, user_id, origin).note, forwarded=True
            )
            return () if note is None else (note,)

        unmarked = (gate.ORIGINAL_NOT_MARKED_FORWARDED,)
        return _Outgoing(message, None, None, mark, lambda _filed: unmarked, (original_ref,))

    return _dispatch(ctx, user_id, accounts, account, origin, build, on=used, send_at=send_at)
