"""The worker's tasks, and queueing runs of rule sets and the mail index's syncs for them.

A run is queued as an ``app.filter_run`` row with no ``started_at`` plus the job
``run_rule_set(run_id)``, in one transaction: by Run now (the API), by the scheduled dispatcher
below, when the app's own actions changed a folder (``mailroom.filters.changes``), and when the
index's sync or the check of the rule sets' folders off it finds a change made elsewhere
(``mailroom.filters.own``). Those run only with the
``filters`` feature. A mark waits first (``MARK_WAIT``), as a ``wake_rule_set`` job.

With the ``mail`` feature, the index dispatcher queues ``sync_account`` for every account every 5
minutes; it brings the account's index folders in step with its listing and queues one
``sync_due_folders`` for all those due: the turn, gone through in shares of a few seconds, each
queueing the next. ``sync_folder`` syncs one folder: one that IDLE, a write of the app, a held
send or a filter run asks for, or one a job left with more to fetch. The index's routine work (the
turn, and what a job left) is queued at ``ROUTINE_PRIORITY``, so a sync asked for and a filter run
wait at most for the share under way, however long the turn. ``refresh_folders`` syncs an account's
folders a user refreshed, in shares likewise, its first ahead of every other job.

With ``filters``, ``dispatch_rule_folders`` queues ``check_rule_folders`` every 5 minutes for each
account with a runnable ``automatic`` rule set, as the IDLE watch on its INBOX does on a change:
a STATUS of the folders the index does not keep (``mailroom.worker.rule_folders``). The
index's sync wakes the rule sets for the folders it keeps (``mailroom.mail.index.sync``).

A held send's ``send_draft`` is queued by the mail service (``defer_scheduled_send``) in the
transaction writing its ``app.scheduled_send`` row, to run at its time (``mailroom.worker.sends``);
a snooze's ``wake_snooze`` likewise with its ``app.snooze`` row (``mailroom.worker.snoozes``).
An index sync's new rows in INBOX queue ``vacation_reply`` for each while the account's vacation
reply answers (``mailroom.mail.vacation``), in the transaction storing them.

It queues ``note_images`` likewise for each new message whose remote images the user has fetched
on arrival, which writes them down; ``fetch_images``, one at a time for the whole instance and off
every mailbox's lock, fetches those due in shares (``mailroom.mail.arrival_images``).

``send_push`` pushes a message to a user's devices (``mailroom.push.sender``), with the mail
client: it takes no mailbox's lock, so a push never waits for mail nor mail for a push. Its
arguments name what it pushes by ids (``mailroom.push.messages``): the payload is built when it
runs. A device whose push service asks to wait (429, 5xx, no answer) gets the message again from a
job of its own, queued for later (``defer_push``'s ``attempt``), which builds it again. New mail
is recorded for it by the index's sync and settled by ``settle_new_mail``, under the mailbox's lock
(``mailroom.push.new_mail``).
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal, cast

from procrastinate import SyncPsycopgConnector
from procrastinate.exceptions import AlreadyEnqueued
from procrastinate.manager import JobManager
from procrastinate.tasks import configure_task
from sqlalchemy import and_, bindparam, case, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import JSONB

from mailroom.accounts.handled import handled_mark
from mailroom.accounts.store import load_accounts, user_store
from mailroom.config.features import features_from_env
from mailroom.filters.own import prune as prune_own
from mailroom.filters.runs import RunCause, prune_runs
from mailroom.filters.wake import MARK_WAIT, MAX_DEPTH, concerns
from mailroom.mail.arrival_images import any_due as images_due
from mailroom.mail.arrival_images import fetch_due as fetch_due_images
from mailroom.mail.arrival_images import prune as prune_images
from mailroom.models import (
    AccountFilterSettings,
    Filter,
    FilterRun,
    RuleSet,
    RuleSetFolder,
    ScheduledSend,
    Snooze,
)
from mailroom.push.cleared import clear as clear_candidates
from mailroom.push.messages import payload_for
from mailroom.push.new_mail import NEW_MAIL_KINDS, imap_fetch, naming_account
from mailroom.push.new_mail import prune as prune_candidates
from mailroom.push.new_mail import settle as settle_candidates
from mailroom.push.sender import URGENCIES, is_topic
from mailroom.push.sender import send_push as push_to_devices
from mailroom.suggestions.signals import nightly as nightly_suggestions
from mailroom.worker.app import PROCRASTINATE_SCHEMA, app, procrastinate_sql
from mailroom.worker.context import worker_context
from mailroom.worker.images import note_images as note_message_images
from mailroom.worker.index import (
    account_folders_due,
    index_accounts,
    run_folder_sync,
    run_turn_share,
)
from mailroom.worker.old_jobs import delete_old_jobs as delete_ended_jobs
from mailroom.worker.rule_folders import check_rule_folders as check_folders
from mailroom.worker.rule_folders import push_watched_accounts
from mailroom.worker.runs import execute_run
from mailroom.worker.sends import send_scheduled
from mailroom.worker.snoozes import wake_snooze as wake_snoozed
from mailroom.worker.vacation import reply_vacation

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from procrastinate.types import JSONDict, JSONValue
    from sqlalchemy import ColumnElement, Select
    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session

    from mailroom.filters.wake import Cause, FolderChange
    from mailroom.push.messages import Push
    from mailroom.push.sender import Urgency
    from mailroom_core.config import AccountConfig

logger = logging.getLogger(__name__)

RUN_RULE_SET: Final = "run_rule_set"
"""The job running one queued ``app.filter_run`` (its ``run_id``) of a rule set."""
WAKE_RULE_SET: Final = "wake_rule_set"
"""The job queueing a run of an automatic rule set that a mark woke, once it waited."""
DISPATCH_SCHEDULED: Final = "dispatch_scheduled"
"""The periodic job queueing the scheduled rule sets that are due."""
DISPATCH_INDEX: Final = "dispatch_index"
"""The periodic job queueing ``sync_account`` for every account."""
SYNC_ACCOUNT: Final = "sync_account"
"""The job bringing one account's index folders in step and queueing the turn of those due."""
SYNC_DUE_FOLDERS: Final = "sync_due_folders"
"""The job running one share of the turn over an account's due folders (its ``folder_ids``)."""
SYNC_FOLDER: Final = "sync_folder"
"""The job running one share of an indexed folder's sync."""
REFRESH_FOLDERS: Final = "refresh_folders"
"""The job running one share of the refreshes the user asked of an account's folders (its
``folder_ids``; ``refreshes``: those each refresh still awaits, by its id)."""
CHECK_RULE_FOLDERS: Final = "check_rule_folders"
"""The job checking an account's folders of ``automatic`` rule sets off the index
(``mailroom.worker.rule_folders``)."""
DISPATCH_RULE_FOLDERS: Final = "dispatch_rule_folders"
"""The periodic job queueing ``check_rule_folders`` for every account with such a rule set."""
SEND_DRAFT: Final = "send_draft"
"""The job sending one scheduled draft (its ``app.scheduled_send`` row) through the send gate."""
WAKE_SNOOZE: Final = "wake_snooze"
"""The job bringing one snoozed message (its ``app.snooze`` row) back to its folder."""
VACATION_REPLY: Final = "vacation_reply"
"""The job answering one new message (its ref) with its account's vacation reply."""
NOTE_IMAGES: Final = "note_images"
"""The job writing down one new message's remote images to fetch (``mailroom.worker.images``)."""
FETCH_IMAGES: Final = "fetch_images"
"""The job fetching the remote images due (``mailroom.mail.arrival_images``)."""
IMAGES_SHARE_SECONDS: Final = 20.0
"""How long ``fetch_images`` goes on before it leaves the rest to a later job."""
NOTE_AGAIN: Final = timedelta(minutes=5)
"""The wait before ``note_images`` reads a message once more."""
SEND_PUSH: Final = "send_push"
"""The job pushing one message to a user's devices (``mailroom.push.sender``)."""
SETTLE_NEW_MAIL: Final = "settle_new_mail"
"""The job settling an account's new mail for the push (``mailroom.push.new_mail``)."""
SETTLE_NEW_MAIL_LATER: Final = "settle_new_mail_later"
"""The job queueing ``settle_new_mail`` once its fallback time comes."""
CLEAR_PUSHED: Final = "clear_pushed"
"""The job clearing an account's pushed mail read, moved or Handled since
(``mailroom.push.cleared``)."""
SUGGEST_FILTERS: Final = "suggest_filters"
"""The job computing one user's filter suggestions again (``mailroom.suggestions.engine``)."""
DISPATCH_SUGGESTIONS: Final = "dispatch_suggestions"
"""The nightly job queueing ``suggest_filters`` for every user who learns, and forgetting the
triage signals past the audit retention."""
DELETE_OLD_JOBS: Final = "delete_old_jobs"
"""The periodic job deleting the jobs that ended a while ago (``mailroom.worker.old_jobs``)."""
REFRESH_PRIORITY: Final = 1
"""The priority of a refresh's first share, which the user waits for on the screen; its later ones
take their turn at ``ASKED_PRIORITY``."""
ASKED_PRIORITY: Final = 0
"""procrastinate's default priority: what someone waits for (a filter run, a sync of a folder that
changed)."""
ROUTINE_PRIORITY: Final = -1
"""The priority of the index's routine work, which every other job goes ahead of."""
_IN_TRANSACTION: Final = JobManager(SyncPsycopgConnector())
"""Defers jobs on a connection the caller passes, never its own (it is never opened): the app's
connector, once the worker opens it asynchronously, would take that connection for an async one."""
SCHEDULE_SLACK: Final = timedelta(seconds=30)
"""A scheduled rule set is due this much early: its last run was queued a moment after the
dispatcher's minute began, and would otherwise wait a whole extra minute."""


@app.task(name="ping")
def ping() -> None:
    """Does nothing: proves a job goes from the queue through a worker."""
    logger.info("pong")


@app.task(name=RUN_RULE_SET)
def run_rule_set(run_id: int) -> None:
    """Run the queued run ``run_id``: start it, run its rule set's enabled filters, and record the
    report or the error (``mailroom.worker.runs.execute_run``)."""
    if not features_from_env().filters:
        # The job ends here; the run stays open until the next worker start closes it as
        # interrupted (``close_interrupted_runs``).
        logger.info("Filters are off: run %s is not run.", run_id, extra={"run_id": run_id})
        return
    context = worker_context()
    with context.sessions() as db:
        execute_run(db, run_id, context.mailboxes)


@app.task(name=WAKE_RULE_SET)
def wake_rule_set(
    rule_set_id: int,
    account_id: int,
    woken_by: int | None = None,
    depth: int = 0,
    chosen: list[str] | None = None,
) -> None:
    """Queue the run a mark asked for of the rule set on the account (on its folder ``chosen``
    there, for a rule set on chosen folders), if it still runs there."""
    if not features_from_env().filters:
        return
    with worker_context().sessions() as db:
        queue_woken_run(db, rule_set_id, account_id, woken_by=woken_by, depth=depth, chosen=chosen)
        db.commit()


@app.periodic(cron="* * * * *")
@app.task(name=DISPATCH_SCHEDULED, queueing_lock=DISPATCH_SCHEDULED)
def dispatch_scheduled(timestamp: int) -> None:
    """Every minute: queue a run of each scheduled rule set that is due, and forget the app's own
    changes that expired (``mailroom.filters.own``)."""
    if not features_from_env().filters:
        return
    now = datetime.fromtimestamp(timestamp, UTC)
    with worker_context().sessions() as db:
        queue_scheduled_runs(db, now)
        prune_own(db, now)
        db.commit()


@app.periodic(cron="*/5 * * * *")
@app.task(name=DISPATCH_INDEX, queueing_lock=DISPATCH_INDEX)
def dispatch_index(timestamp: int) -> None:
    """Every 5 minutes, with the mail client: queue ``sync_account`` for every account, forget
    the new mail found for the push a day ago (``mailroom.push.new_mail``) and the images fetched on
    arrival past their time, and queue the fetch of those due again."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        queue_index_accounts(db, context.mailboxes.engine)
        now = datetime.fromtimestamp(timestamp, UTC)
        prune_candidates(db, now)
        prune_images(db, now)
        if images_due(db, now):
            queue_image_fetch(db)
        db.commit()


@app.task(name=SYNC_ACCOUNT)
def sync_account(user_id: int, account_id: int) -> None:
    """Bring the account's index folders in step with its listing, then queue the turn of those
    due. While an earlier turn still waits, it goes on instead: begun again every time, a turn
    longer than the 5 minutes would never reach its last folders."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        due = account_folders_due(db, context.mailboxes, user_id, account_id, datetime.now(UTC))
        queue_turn(db, user_id, account_id, due)
        db.commit()


@app.task(name=SYNC_DUE_FOLDERS)
def sync_due_folders(user_id: int, account_id: int, folder_ids: list[int]) -> None:
    """One share of the turn over the account's due folders; the rest queued as the next one, and
    each folder with more to fetch as a ``sync_folder`` of its own."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        left = run_turn_share(db, context.mailboxes, user_id, account_id, folder_ids)
        queue_turn(db, user_id, account_id, left.rest)
        for folder_id in left.unfinished:
            queue_folder_sync(db, user_id, account_id, folder_id, priority=ROUTINE_PRIORITY)
        db.commit()


@app.task(name=REFRESH_FOLDERS)
def refresh_folders(
    user_id: int, account_id: int, folder_ids: list[int], refreshes: dict[str, list[int]]
) -> None:
    """One share of the refreshes of the account's folders, however lately they were synced; the
    rest queued as the next one, so that the refreshes awaiting it run on (``refresh_running``),
    and each folder with more to fetch as a ``sync_folder`` of its own."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        left = run_turn_share(
            db, context.mailboxes, user_id, account_id, folder_ids, refreshing=True
        )
        if left.rest:
            rest = set(left.rest)
            awaited = {key: [i for i in ids if i in rest] for key, ids in refreshes.items()}
            waiting = {key: ids for key, ids in awaited.items() if ids}
            _queue_refreshes(db, user_id, account_id, left.rest, waiting, ASKED_PRIORITY)
        for folder_id in left.unfinished:
            queue_folder_sync(db, user_id, account_id, folder_id, priority=ROUTINE_PRIORITY)
        db.commit()


@app.task(name=SYNC_FOLDER)
def sync_folder(user_id: int, account_id: int, folder_id: int) -> None:
    """One share of the indexed folder's sync; the next one queued when there is more."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        if run_folder_sync(db, context.mailboxes, user_id, account_id, folder_id):
            # A first sync's, or a burst's older mail: its newest is in.
            queue_folder_sync(db, user_id, account_id, folder_id, priority=ROUTINE_PRIORITY)
            db.commit()


@app.periodic(cron="*/5 * * * *")
@app.task(name=DISPATCH_RULE_FOLDERS, queueing_lock=DISPATCH_RULE_FOLDERS)
def dispatch_rule_folders(timestamp: int) -> None:
    """Every 5 minutes: queue ``check_rule_folders`` for every account with a runnable
    ``automatic`` rule set, with filters, with or without the mail client; and, with the mail
    client, for every account with notification folders of a user the push reaches (the check
    watches those the index does not keep)."""
    _ = timestamp
    features = features_from_env()
    if not (features.filters or features.mail):
        return
    with worker_context().sessions() as db:
        accounts: set[tuple[int, int]] = set()
        if features.filters:
            accounts.update(
                db.execute(
                    runnable_rule_sets("automatic")
                    .with_only_columns(RuleSet.user_id, AccountFilterSettings.account_id)
                    .distinct()
                ).tuples()
            )
        if features.mail:
            accounts.update(push_watched_accounts(db))
        for user_id, account_id in sorted(accounts):
            queue_rule_folder_check(db, user_id, account_id, priority=ROUTINE_PRIORITY)
        db.commit()


@app.periodic(cron="17 * * * *")
@app.task(name=DELETE_OLD_JOBS, queueing_lock=DELETE_OLD_JOBS, priority=ROUTINE_PRIORITY)
def delete_old_jobs(timestamp: int) -> None:
    """Every hour: delete the jobs that ended over 7 days ago."""
    with worker_context().sessions() as db:
        deleted = delete_ended_jobs(db, datetime.fromtimestamp(timestamp, UTC))
    if deleted:
        logger.info("old_jobs_deleted", extra={"event": "old_jobs_deleted", "deleted": deleted})


@app.task(name=CHECK_RULE_FOLDERS)
def check_rule_folders(
    user_id: int, account_id: int, *, idle: bool = False, marked: bool = False
) -> None:
    """Check the account's folders of ``automatic`` rule sets, and those watched for the push, off
    the index (``mailroom.worker.rule_folders``)."""
    features = features_from_env()
    if not (features.filters or features.mail):
        return
    context = worker_context()
    with context.sessions() as db:
        check_folders(db, context.mailboxes, user_id, account_id, idle=idle, marked=marked)


@app.task(name=SEND_DRAFT)
def send_draft(scheduled_id: int) -> None:
    """Send the scheduled draft ``scheduled_id`` (``mailroom.worker.sends.send_scheduled``)."""
    if not features_from_env().mail:
        # The row stays held: the user can cancel it, and it goes nowhere.
        return
    context = worker_context()
    send_scheduled(context.sessions, context.mailboxes, scheduled_id)


@app.task(name=WAKE_SNOOZE)
def wake_snooze(snooze_id: int) -> None:
    """Bring the snoozed message ``snooze_id`` back (``mailroom.worker.snoozes.wake_snooze``)."""
    if not features_from_env().mail:
        # The row stays: the next worker with the mail client queues its job again.
        return
    context = worker_context()
    wake_snoozed(context.sessions, context.mailboxes, snooze_id)


@app.task(name=VACATION_REPLY)
def vacation_reply(user_id: int, account_id: int, ref: str) -> None:
    """Answer the new message ``ref`` with the account's vacation reply, unless its checks
    refuse it (``mailroom.worker.vacation.reply_vacation``)."""
    if not features_from_env().mail:
        return
    context = worker_context()
    reply_vacation(context.sessions, context.mailboxes, user_id, account_id, ref)


@app.task(name=NOTE_IMAGES)
def note_images(user_id: int, account_id: int, ref: str, again: bool = False) -> None:
    """Write down the remote images of the new message ``ref`` and queue their fetch
    (``mailroom.worker.images.note_images``); once more (``again``) after ``NOTE_AGAIN`` when the
    mail server did not answer."""
    if not features_from_env().mail:
        return
    context = worker_context()
    noted = note_message_images(context.sessions, context.mailboxes, user_id, account_id, ref)
    with context.sessions() as db:
        if noted:
            queue_image_fetch(db)
        elif noted is None and not again:
            _note_images_again(db, user_id, account_id, ref)
        db.commit()


@app.task(name=FETCH_IMAGES)
def fetch_images() -> None:
    """One share of the remote images due (``mailroom.mail.arrival_images.fetch_due``); the next
    one queued when there are more."""
    if not features_from_env().mail:
        return
    until = time.monotonic() + IMAGES_SHARE_SECONDS
    with worker_context().sessions() as db:
        while fetch_due_images(db, datetime.now(UTC)):
            if time.monotonic() >= until:
                queue_image_fetch(db)
                db.commit()
                return


@app.task(name=SEND_PUSH)
def send_push(
    user_id: int,
    push: JSONDict,
    device_ids: list[int] | None = None,
    urgency: str = "normal",
    topic: str | None = None,
    attempt: int = 1,
) -> None:
    """Push what ``push`` names (``mailroom.push.messages``), its payload built now, to the user's
    devices (``device_ids`` alone, when given); a device to try again later gets a job of its own,
    ``attempt`` one more, which builds it again. Nothing when there is nothing to push any more."""
    if not features_from_env().mail:
        return
    context = worker_context()
    accounts: Sequence[AccountConfig] = ()
    if push.get("kind") in NEW_MAIL_KINDS:
        # Before the session: the store reads on a connection of its own.
        accounts = load_accounts(user_store(context.mailboxes.engine, user_id)).settings.account
    with context.sessions() as db:
        payload = payload_for(db, user_id, push)
        if payload is None:
            return
        payload = naming_account(payload, accounts)
        outcomes = push_to_devices(
            db,
            context.push_subkey,
            user_id,
            payload,
            device_ids=device_ids,
            urgency=cast("Urgency", urgency) if urgency in URGENCIES else "normal",
            topic=topic,
            attempt=attempt,
        )
        retries = [outcome for outcome in outcomes if outcome.result == "retry"]
        for outcome in retries:
            defer_push(
                db,
                user_id=user_id,
                push=push,
                device_ids=[outcome.device_id],
                urgency=urgency,
                topic=topic,
                attempt=attempt + 1,
                schedule_at=datetime.now(UTC) + timedelta(seconds=outcome.retry_after or 0),
            )
        db.commit()


def defer_push(
    db: Session,
    *,
    user_id: int,
    push: Push,
    device_ids: list[int] | None = None,
    urgency: str = "normal",
    topic: str | None = None,
    attempt: int = 1,
    schedule_at: datetime | None = None,
) -> int:
    """Queue ``send_push`` of ``push`` (ids only: ``mailroom.push.messages``) inside ``db``'s
    transaction (the caller commits); its job id. No mailbox lock, no queueing lock: every push
    is its own job."""
    if urgency not in URGENCIES or (topic is not None and not is_topic(topic)):
        msg = "not an Urgency or a Topic"
        raise ValueError(msg)
    return _defer(
        db,
        SEND_PUSH,
        lock=None,
        queueing_lock=None,
        schedule_at=schedule_at,
        arguments={
            "user_id": user_id,
            "push": dict(push),
            "device_ids": None if device_ids is None else list(device_ids),
            "urgency": urgency,
            "topic": topic,
            "attempt": attempt,
        },
    )


@app.task(name=SETTLE_NEW_MAIL)
def settle_new_mail(user_id: int, account_id: int) -> None:
    """Settle the account's new mail for the push (``mailroom.push.new_mail.settle``)."""
    if not features_from_env().mail:
        return
    context = worker_context()
    with context.sessions() as db:
        settle_candidates(db, user_id, account_id, imap_fetch(context.mailboxes, user_id))


@app.task(name=SETTLE_NEW_MAIL_LATER)
def settle_new_mail_later(user_id: int, account_id: int) -> None:
    """Queue ``settle_new_mail`` for the account, its fallback time come."""
    if not features_from_env().mail:
        return
    with worker_context().sessions() as db:
        queue_settle(db, user_id, account_id)
        db.commit()


@app.task(name=SUGGEST_FILTERS)
def suggest_filters(user_id: int) -> None:
    """Compute the user's filter suggestions again (``mailroom.suggestions.engine.refresh``)."""
    if not features_from_env().filters:
        return
    # Late: the engine reads the filters' service, which queues runs through this module.
    from mailroom.suggestions.engine import refresh as refresh_suggestions

    with worker_context().sessions() as db:
        refresh_suggestions(db, user_id)


@app.periodic(cron="23 3 * * *")
@app.task(name=DISPATCH_SUGGESTIONS, queueing_lock=DISPATCH_SUGGESTIONS)
def dispatch_suggestions(timestamp: int) -> None:
    """Every night: forget the triage signals past the audit retention, and queue
    ``suggest_filters`` for every user who learns, so that suggestions age out."""
    if not features_from_env().filters:
        return
    with worker_context().sessions() as db:
        for user_id in nightly_suggestions(db, datetime.fromtimestamp(timestamp, UTC)):
            queue_suggest(db, user_id)
        db.commit()


def queue_suggest(db: Session, user_id: int) -> None:
    """Queue ``suggest_filters`` for the user (the caller commits): one waiting and one running at
    a time, so two never write the same suggestion; it reads the signals once it runs, after the
    change that queued it."""
    lock = f"suggest:{user_id}"
    _defer_once(
        db,
        SUGGEST_FILTERS,
        lock=lock,
        queueing_lock=lock,
        priority=ROUTINE_PRIORITY,
        user_id=user_id,
    )


@app.task(name=CLEAR_PUSHED)
def clear_pushed(user_id: int, account_id: int) -> None:
    """Clear the account's pushed mail that no longer needs its notification
    (``mailroom.push.cleared.clear``)."""
    if not features_from_env().mail:
        return
    with worker_context().sessions() as db:
        clear_candidates(db, user_id, account_id)


def queue_clear_pushed(db: Session, user_id: int, account_id: int) -> None:
    """Queue ``clear_pushed`` for the account (the caller commits), one waiting at a time: it
    reads the index once it runs, after the change that queued it. No mailbox lock: it reads
    the index only."""
    try:
        with db.begin_nested():
            _defer(
                db,
                CLEAR_PUSHED,
                lock=None,
                queueing_lock=f"clear_pushed:{user_id}:{account_id}",
                arguments={"user_id": user_id, "account_id": account_id},
            )
    except AlreadyEnqueued:
        return  # one waiting reads the index after this change too


def queue_settle(db: Session, user_id: int, account_id: int) -> None:
    """Queue ``settle_new_mail`` for the account (the caller commits), under the mailbox's lock,
    behind every job of it queued so far: one already waiting goes to the back."""
    queueing_lock = f"new_mail:{user_id}:{account_id}"
    waiting = db.scalar(
        text(
            f"SELECT id FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE queueing_lock = :queueing_lock AND status = 'todo' FOR UPDATE"
        ),
        {"queueing_lock": queueing_lock},
    )
    if waiting is not None:
        cancel_job(db, waiting)
    try:
        with db.begin_nested():
            _defer(
                db,
                SETTLE_NEW_MAIL,
                lock=mailbox_lock(user_id, account_id),
                queueing_lock=queueing_lock,
                arguments={"user_id": user_id, "account_id": account_id},
            )
    except AlreadyEnqueued:
        return  # queued meanwhile, behind the same jobs


def queue_settle_later(db: Session, user_id: int, account_id: int, at: datetime) -> None:
    """Queue ``settle_new_mail_later`` for the account at ``at`` (the caller commits), one waiting
    per account: one that waits keeps its time. Without the mailbox's lock, as ``send_draft``:
    waiting, it would hold back every later job of the mailbox."""
    try:
        with db.begin_nested():
            _defer(
                db,
                SETTLE_NEW_MAIL_LATER,
                lock=None,
                queueing_lock=f"new_mail_later:{user_id}:{account_id}",
                schedule_at=at,
                arguments={"user_id": user_id, "account_id": account_id},
            )
    except AlreadyEnqueued:
        return


def mailbox_lock(user_id: int, account_id: int) -> str:
    """procrastinate ``lock`` of every job acting on one mailbox: they run one at a time."""
    return f"mailbox:{user_id}:{account_id}"


def rule_set_queueing_lock(
    rule_set_id: int, account_id: int, chosen: Sequence[str] | None = None
) -> str:
    """procrastinate ``queueing_lock``: one waiting run per rule set and account at most, per
    folder (``chosen``) of a rule set on chosen folders."""
    return f"rule_set:{rule_set_id}:{account_id}{_chosen_key(chosen)}"


def _chosen_key(chosen: Sequence[str] | None) -> str:
    """A rule set on chosen folders' folder in a lock's name: a digest of its segments."""
    if chosen is None:
        return ""
    digest = hashlib.sha256(json.dumps(list(chosen)).encode()).hexdigest()
    return f":{digest[:16]}"


def _defer(
    db: Session,
    name: str,
    *,
    lock: str | None,
    queueing_lock: str | None,
    schedule_at: datetime | None = None,
    priority: int = ASKED_PRIORITY,
    arguments: Mapping[str, JSONValue],
) -> int:
    """Queue the task ``name`` with ``arguments`` inside ``db``'s transaction, to run from
    ``schedule_at`` (else at once); its job id. Raises procrastinate's ``AlreadyEnqueued`` when a
    job with ``queueing_lock`` is already waiting (the transaction is then unusable: run this
    inside a savepoint)."""
    with procrastinate_sql(db) as connection:
        return configure_task(
            name=name,
            job_manager=_IN_TRANSACTION,
            lock=lock,
            queueing_lock=queueing_lock,
            schedule_at=schedule_at,
            priority=priority,
            connection=connection,
        ).defer(**arguments)


def cancel_job(db: Session, job_id: int) -> bool:
    """Delete the job ``job_id`` inside ``db``'s transaction while it is waiting; whether it
    was."""
    with procrastinate_sql(db) as connection:
        return _IN_TRANSACTION.cancel_job_by_id(job_id, delete_job=True, connection=connection)


def defer_rule_set_run(
    db: Session,
    *,
    run_id: int,
    rule_set_id: int,
    user_id: int,
    account_id: int,
    chosen: Sequence[str] | None = None,
) -> int:
    """Queue ``run_rule_set`` for ``run_id`` inside ``db``'s transaction, so the job exists exactly
    when the run row does. Returns the job id. Raises procrastinate's ``AlreadyEnqueued`` when a
    run of the rule set on the account is already waiting (the transaction is then unusable: run
    this inside a savepoint)."""
    return _defer(
        db,
        RUN_RULE_SET,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=rule_set_queueing_lock(rule_set_id, account_id, chosen),
        arguments={"run_id": run_id},
    )


def defer_scheduled_send(db: Session, *, scheduled_id: int, send_at: datetime) -> int:
    """Queue ``send_draft`` for the scheduled send ``scheduled_id`` from ``send_at``, inside
    ``db``'s transaction, so the job exists exactly when the row does; its job id. Without the
    mailbox's lock: a job waiting for its time would hold back every later one of the mailbox,
    and a send goes alongside them as the API's does."""
    return _defer(
        db,
        SEND_DRAFT,
        lock=None,
        queueing_lock=f"scheduled_send:{scheduled_id}",
        schedule_at=send_at,
        arguments={"scheduled_id": scheduled_id},
    )


def defer_snooze_wake(db: Session, *, snooze_id: int, until: datetime | None) -> int:
    """Queue ``wake_snooze`` for the snooze ``snooze_id`` from ``until`` (None: at once), inside
    ``db``'s transaction, so the job exists exactly when the row does; its job id. Without the
    mailbox's lock, as ``send_draft``: waiting for its time, it would hold back every later job
    of the mailbox."""
    return _defer(
        db,
        WAKE_SNOOZE,
        lock=None,
        queueing_lock=f"snooze:{snooze_id}",
        schedule_at=until,
        arguments={"snooze_id": snooze_id},
    )


def _alive(db: Session, task: str) -> set[int]:
    """The ids of the jobs of ``task`` waiting or running."""
    queued = text(
        f"SELECT id FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE task_name = :name AND status IN ('todo', 'doing')"
    )
    return set(db.scalars(queued, {"name": task}))


def requeue_interrupted_sends(db: Session) -> list[int]:
    """Queue ``send_draft`` again for each scheduled send whose job is neither waiting nor running,
    and commit (at start, once a stopped worker's jobs are marked failed): one left ``sending``
    runs at once, and its send key keeps it from going out twice. The rows' ids."""
    alive = _alive(db, SEND_DRAFT)
    lost = [
        scheduled
        for scheduled in db.scalars(
            select(ScheduledSend)
            .where(ScheduledSend.state.in_(("held", "sending")))
            .order_by(ScheduledSend.id)
        )
        if scheduled.job_id not in alive
    ]
    for scheduled in lost:
        scheduled.job_id = defer_scheduled_send(
            db, scheduled_id=scheduled.id, send_at=scheduled.send_at
        )
    db.commit()
    if lost:
        logger.warning(
            "scheduled_sends_requeued",
            extra={"event": "scheduled_sends_requeued", "count": len(lost)},
        )
    return [scheduled.id for scheduled in lost]


def requeue_lost_snoozes(db: Session) -> list[int]:
    """Queue ``wake_snooze`` again for each snooze whose job is neither waiting nor running, and
    commit (at start, once a stopped worker's jobs are marked failed): one due runs at once. The
    rows' ids."""
    alive = _alive(db, WAKE_SNOOZE)
    lost = [
        row
        for row in db.scalars(select(Snooze).order_by(Snooze.id).with_for_update())
        if row.job_id not in alive
    ]
    for row in lost:
        row.job_id = defer_snooze_wake(db, snooze_id=row.id, until=row.until)
    db.commit()
    if lost:
        logger.warning("snoozes_requeued", extra={"event": "snoozes_requeued", "count": len(lost)})
    return [row.id for row in lost]


def _defer_once(
    db: Session,
    name: str,
    *,
    lock: str,
    queueing_lock: str,
    priority: int = ASKED_PRIORITY,
    **arguments: JSONValue,
) -> bool:
    """``_defer`` in a savepoint of ``db``'s transaction (the caller commits); False when a job
    with ``queueing_lock`` was already waiting, which then takes ``priority`` if that is higher."""
    try:
        with db.begin_nested():
            _defer(
                db,
                name,
                lock=lock,
                queueing_lock=queueing_lock,
                priority=priority,
                arguments=arguments,
            )
    except AlreadyEnqueued:
        # One that has started meanwhile keeps its own: it reads the mailbox after this call.
        db.execute(
            text(
                f"UPDATE {PROCRASTINATE_SCHEMA}.procrastinate_jobs SET priority = :priority"
                " WHERE queueing_lock = :queueing_lock AND status = 'todo'"
                " AND priority < :priority"
            ),
            {"priority": priority, "queueing_lock": queueing_lock},
        )
        return False
    return True


def defer_vacation_reply(db: Session, *, user_id: int, account_id: int, ref: str) -> bool:
    """Queue ``vacation_reply`` for the message ``ref`` (the caller commits), once while one
    waits; whether it was queued."""
    return _defer_once(
        db,
        VACATION_REPLY,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=f"vacation:{user_id}:{ref}",
        user_id=user_id,
        account_id=account_id,
        ref=ref,
    )


def defer_note_images(db: Session, *, user_id: int, account_id: int, ref: str) -> bool:
    """Queue ``note_images`` for the message ``ref`` (the caller commits), once while one waits,
    behind the filter runs waiting on its mailbox; whether it was queued."""
    return _defer_once(
        db,
        NOTE_IMAGES,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=f"images:{user_id}:{ref}",
        priority=ROUTINE_PRIORITY,
        user_id=user_id,
        account_id=account_id,
        ref=ref,
    )


def _note_images_again(db: Session, user_id: int, account_id: int, ref: str) -> None:
    """Queue ``note_images`` for ``ref`` in ``NOTE_AGAIN`` (the caller commits). Without the
    mailbox's lock, as ``queue_settle_later``."""
    _defer(
        db,
        NOTE_IMAGES,
        lock=None,
        queueing_lock=None,
        schedule_at=datetime.now(UTC) + NOTE_AGAIN,
        arguments={"user_id": user_id, "account_id": account_id, "ref": ref, "again": True},
    )


def queue_image_fetch(db: Session) -> bool:
    """Queue ``fetch_images`` (the caller commits), one waiting and one running at most; whether
    it was queued."""
    return _defer_once(
        db, FETCH_IMAGES, lock=FETCH_IMAGES, queueing_lock=FETCH_IMAGES, priority=ROUTINE_PRIORITY
    )


def queue_index_accounts(db: Session, engine: Engine) -> int:
    """Queue ``sync_account`` for every account of every user (the caller commits), one waiting
    per account at most; how many were queued."""
    return sum(
        _defer_once(
            db,
            SYNC_ACCOUNT,
            lock=mailbox_lock(user_id, account_id),
            queueing_lock=f"index_account:{user_id}:{account_id}",
            priority=ROUTINE_PRIORITY,
            user_id=user_id,
            account_id=account_id,
        )
        for user_id, account_id in index_accounts(db, engine)
    )


def queue_turn(db: Session, user_id: int, account_id: int, folder_ids: Sequence[int]) -> bool:
    """Queue ``sync_due_folders`` for the account's folders ``folder_ids``, if any (the caller
    commits), one waiting per account at most; whether it was queued."""
    if not folder_ids:
        return False
    return _defer_once(
        db,
        SYNC_DUE_FOLDERS,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=f"index_turn:{user_id}:{account_id}",
        priority=ROUTINE_PRIORITY,
        user_id=user_id,
        account_id=account_id,
        folder_ids=list(folder_ids),
    )


def queue_folder_sync(
    db: Session,
    user_id: int,
    account_id: int,
    folder_id: int,
    *,
    priority: int = ASKED_PRIORITY,
) -> bool:
    """Queue ``sync_folder`` for the indexed folder (the caller commits), one waiting per folder
    at most, at the highest ``priority`` asked of it; whether it was queued."""
    return _defer_once(
        db,
        SYNC_FOLDER,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=f"index_folder:{folder_id}",
        priority=priority,
        user_id=user_id,
        account_id=account_id,
        folder_id=folder_id,
    )


def queue_rule_folder_check(
    db: Session,
    user_id: int,
    account_id: int,
    *,
    priority: int = ASKED_PRIORITY,
    idle: bool = False,
    marked: bool = False,
) -> bool:
    """Queue ``check_rule_folders`` for the account (the caller commits), one waiting per account
    at most, at the highest ``priority`` asked of it, and ``idle`` once a watch asked, ``marked``
    once one heard a FETCH on INBOX; whether it was queued."""
    queueing_lock = f"rule_folders:{user_id}:{account_id}"
    queued = _defer_once(
        db,
        CHECK_RULE_FOLDERS,
        lock=mailbox_lock(user_id, account_id),
        queueing_lock=queueing_lock,
        priority=priority,
        user_id=user_id,
        account_id=account_id,
        idle=idle,
        marked=marked,
    )
    heard = {name: True for name, asked in (("idle", idle), ("marked", marked)) if asked}
    if not queued and heard:
        told = text(
            f"UPDATE {PROCRASTINATE_SCHEMA}.procrastinate_jobs SET args = args || :heard"
            " WHERE queueing_lock = :queueing_lock AND status = 'todo'"
        ).bindparams(bindparam("heard", type_=JSONB))
        with procrastinate_sql(db):
            db.execute(told, {"heard": heard, "queueing_lock": queueing_lock})
    return queued


def queue_refresh(
    db: Session, user_id: int, account_id: int, folder_ids: Sequence[int], *, refresh_id: str
) -> None:
    """Queue ``refresh_folders`` for the account's folders ``folder_ids``, if any, ahead of those
    of one already waiting, which then syncs both (the caller commits)."""
    if folder_ids:
        refreshes = {refresh_id: list(folder_ids)}
        _queue_refreshes(db, user_id, account_id, folder_ids, refreshes, REFRESH_PRIORITY)


def _queue_refreshes(
    db: Session,
    user_id: int,
    account_id: int,
    folder_ids: Sequence[int],
    refreshes: Mapping[str, list[int]],
    priority: int,
) -> None:
    """Queue a ``refresh_folders`` inside ``db``'s transaction, one waiting per account at most:
    one that waits takes these on, at the higher of the two priorities."""
    queueing_lock = f"index_refresh:{user_id}:{account_id}"
    waiting = text(
        f"SELECT id, args FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE queueing_lock = :queueing_lock AND status = 'todo' FOR UPDATE"
    )
    while True:
        job = db.execute(waiting, {"queueing_lock": queueing_lock}).one_or_none()
        if job is not None:
            break
        arguments: dict[str, JSONValue] = {
            "user_id": user_id,
            "account_id": account_id,
            "folder_ids": list(folder_ids),
            "refreshes": {key: list(ids) for key, ids in refreshes.items()},
        }
        try:
            with db.begin_nested():
                _defer(
                    db,
                    REFRESH_FOLDERS,
                    lock=mailbox_lock(user_id, account_id),
                    queueing_lock=queueing_lock,
                    priority=priority,
                    arguments=arguments,
                )
        except AlreadyEnqueued:
            continue  # Queued meanwhile: it waits, or has started and left the way free.
        return
    # What was asked just now goes first, what a share left goes last.
    asked, queued = list(folder_ids), job.args["folder_ids"]
    first, then = (asked, queued) if priority == REFRESH_PRIORITY else (queued, asked)
    merged: dict[str, list[int]] = dict(job.args["refreshes"])
    for key, ids in refreshes.items():
        merged[key] = list(dict.fromkeys([*merged.get(key, ()), *ids]))
    update = text(
        f"UPDATE {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " SET args = :args, priority = GREATEST(priority, :priority) WHERE id = :id"
    ).bindparams(bindparam("args", type_=JSONB))
    args = {
        **job.args,
        "folder_ids": list(dict.fromkeys([*first, *then])),
        "refreshes": merged,
    }
    db.execute(update, {"args": args, "priority": priority, "id": job.id})


def refresh_running(db: Session, user_id: int, refresh_id: str) -> bool:
    """Whether a share of the user's refresh ``refresh_id`` still waits or runs."""
    query = text(
        f"SELECT EXISTS (SELECT FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE status IN ('todo', 'doing') AND task_name = :name"
        " AND args @> jsonb_build_object('user_id', CAST(:user_id AS bigint))"
        " AND jsonb_exists(args->'refreshes', :refresh_id))"
    )
    asked = {"name": REFRESH_FOLDERS, "user_id": user_id, "refresh_id": refresh_id}
    return bool(db.scalar(query, asked))


def folder_syncs_running(db: Session, folder_ids: Sequence[int]) -> set[int]:
    """Which of the indexed folders ``folder_ids`` may be syncing now: those of a ``sync_folder``
    running, and every one of a turn's or a refresh's share running. A sync that
    surveyed its folder before a write may store the flags it read over that write's."""
    if not folder_ids:
        return set()
    query = text(
        "SELECT folder.id::bigint"
        f" FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs AS job,"
        " jsonb_array_elements_text(CASE job.task_name"
        " WHEN :folder THEN jsonb_build_array(job.args->'folder_id')"
        " ELSE job.args->'folder_ids' END) AS folder(id)"
        " WHERE job.task_name IN (:folder, :turn, :refresh) AND job.status = 'doing'"
        " AND folder.id::bigint = ANY(:ids)"
    )
    names = {"folder": SYNC_FOLDER, "turn": SYNC_DUE_FOLDERS, "refresh": REFRESH_FOLDERS}
    return set(db.scalars(query, {**names, "ids": list(folder_ids)}))


def queue_run(
    db: Session,
    rule_set: RuleSet,
    account_id: int,
    trigger: str,
    *,
    cause: RunCause,
    woken_by: int | None = None,
    depth: int = 0,
    chosen: Sequence[str] | None = None,
) -> int | None:
    """Queue a run of ``rule_set`` on ``account_id`` (its own, or one of an all-accounts rule
    set's; for a rule set on chosen folders, on its folder ``chosen`` there) in ``db``'s
    transaction (the caller commits) and prune that account's (that folder's) history of it;
    ``cause``, ``woken_by`` and ``depth`` as the run keeps them (``FilterRun``).
    Returns the run's id, or None when a run of it there is already waiting."""
    run = FilterRun(
        rule_set_id=rule_set.id,
        account_id=account_id,
        folder=None if chosen is None else list(chosen),
        trigger=trigger,
        cause=cause,
        dry_run=False,
        woken_by=woken_by,
        depth=depth,
    )
    try:
        with db.begin_nested():
            db.add(run)
            db.flush()
            defer_rule_set_run(
                db,
                run_id=run.id,
                rule_set_id=rule_set.id,
                user_id=rule_set.user_id,
                account_id=account_id,
                chosen=chosen,
            )
    except AlreadyEnqueued:
        return None
    prune_runs(db, rule_set.id, account_id, chosen=chosen)
    logger.info(
        "run_queued",
        extra={
            "event": "run_queued",
            "user_id": rule_set.user_id,
            "rule_set_id": rule_set.id,
            "account_id": account_id,
            "run_id": run.id,
            "trigger": trigger,
            "cause": cause,
            "woken_by": woken_by,
            "depth": depth,
        },
    )
    return run.id


def runnable_rule_sets(trigger: str) -> Select[RuleSet, int, list[str] | None]:
    """The enabled rule sets with ``trigger``, each with an account it runs on whose Run filters
    is on: its own, or each such account of the user's for an all-accounts rule set; and None,
    or for a rule set on chosen folders, each of them in such an account (``RuleSetFolder``)."""
    return (
        select(RuleSet, AccountFilterSettings.account_id, RuleSetFolder.folder)
        .outerjoin(RuleSetFolder, RuleSetFolder.rule_set_id == RuleSet.id)
        .join(
            AccountFilterSettings,
            and_(
                AccountFilterSettings.user_id == RuleSet.user_id,
                or_(
                    # For all accounts; one on chosen folders (folder ``{}``) runs only where it
                    # chose one, never everywhere, even with none left.
                    and_(RuleSet.account_id.is_(None), func.cardinality(RuleSet.folder) > 0),
                    AccountFilterSettings.account_id == RuleSet.account_id,
                    AccountFilterSettings.account_id == RuleSetFolder.account_id,
                ),
            ),
        )
        .where(RuleSet.enabled, RuleSet.trigger == trigger, AccountFilterSettings.run_filters)
    )


def runs_on_folder(folder: Sequence[str]) -> ColumnElement[bool]:
    """For ``runnable_rule_sets``: those running on ``folder`` of the account, chosen or not."""
    return or_(RuleSet.folder == list(folder), RuleSetFolder.folder == list(folder))


def due_rule_sets(db: Session, now: datetime) -> Sequence[tuple[RuleSet, int, list[str] | None]]:
    """The runnable scheduled rule sets, each with its account (and chosen folder), never run
    there on schedule, or last queued there on schedule at least their interval (less
    ``SCHEDULE_SLACK``) before ``now``."""
    last = (
        select(func.max(FilterRun.created_at))
        .where(
            FilterRun.rule_set_id == RuleSet.id,
            FilterRun.account_id == AccountFilterSettings.account_id,
            FilterRun.folder.is_not_distinct_from(RuleSetFolder.folder),
            FilterRun.trigger == "scheduled",
        )
        .scalar_subquery()
    )
    every = func.make_interval(0, 0, 0, 0, 0, RuleSet.interval_minutes)
    statement = (
        runnable_rule_sets("scheduled")
        .where(or_(last.is_(None), last + every <= now + SCHEDULE_SLACK))
        .order_by(RuleSet.id, AccountFilterSettings.account_id, RuleSetFolder.folder)
    )
    return [tuple(row) for row in db.execute(statement).all()]  # type: ignore[misc]


def queue_scheduled_runs(db: Session, now: datetime) -> list[int]:
    """Queue a run of each scheduled rule set due at ``now`` on each of its accounts (and chosen
    folders; the caller commits); one with a run already waiting there is skipped. Returns the
    queued runs' ids."""
    queued = (
        queue_run(db, rule_set, account_id, "scheduled", cause="schedule", chosen=chosen)
        for rule_set, account_id, chosen in due_rule_sets(db, now)
    )
    return [run_id for run_id in queued if run_id is not None]


def wake_rule_sets(
    db: Session,
    user_id: int,
    account_id: int,
    folder: Sequence[str],
    change: FolderChange,
) -> list[int]:
    """Wake each runnable ``automatic`` rule set on the folder of ``account_id`` that ``change``
    concerns (``mailroom.filters.wake``), the user's all-accounts ones and those on chosen
    folders included, as ``wake`` does (the caller commits). Returns the ids of the runs
    queued."""
    statement = (
        runnable_rule_sets("automatic")
        .where(
            RuleSet.user_id == user_id,
            AccountFilterSettings.account_id == account_id,
            runs_on_folder(folder),
        )
        .order_by(RuleSet.id)
    )
    rows = db.execute(statement).all()
    chosen = {rule_set.id: place for rule_set, _, place in rows}
    found = [rule_set for rule_set, _, _ in rows]
    woken = (
        wake(db, rule_set, account_id, arrived=change.arrived, chosen=chosen[rule_set.id])
        for rule_set in concerned_by(db, user_id, account_id, found, change)
    )
    return [run_id for run_id in woken if run_id is not None]


def concerned_by(
    db: Session,
    user_id: int,
    account_id: int,
    rule_sets: Sequence[RuleSet],
    change: FolderChange,
) -> list[RuleSet]:
    """Those of ``rule_sets``, on one folder of ``account_id``, that ``change`` there concerns."""
    if change.arrived or not rule_sets:
        return list(rule_sets)
    handled = handled_mark(db, user_id, account_id)
    specs: dict[int, list[dict[str, Any]]] = {rule_set.id: [] for rule_set in rule_sets}
    for rule_set_id, spec in db.execute(
        select(Filter.rule_set_id, Filter.spec).where(Filter.rule_set_id.in_(specs), Filter.enabled)
    ):
        specs[rule_set_id].append(spec)
    return [each for each in rule_sets if concerns(change, each, specs[each.id], handled)]


def wake(
    db: Session,
    rule_set: RuleSet,
    account_id: int,
    *,
    arrived: bool,
    by: Cause | None = None,
    chosen: Sequence[str] | None = None,
) -> int | None:
    """Queue a run of ``rule_set`` on ``account_id`` in ``db``'s transaction: at once for mail that
    ``arrived``, in place of one a mark has waiting; for a mark, ``MARK_WAIT`` after the first one,
    unless a run already waits. ``by``: the run whose actions ask for it; one at ``MAX_DEPTH``
    queues nothing. A run already waiting keeps its time and takes the deeper place in the chain.
    ``chosen``: the folder there of a rule set on chosen folders. Returns the run's id, None when
    none was queued at once."""
    woken_by = None if by is None else by.run_id
    depth = 0 if by is None else min(by.depth + 1, MAX_DEPTH)
    if by is not None and by.depth >= MAX_DEPTH:
        _deepen_run(db, rule_set.id, account_id, woken_by, depth, chosen)
        return None
    if not arrived:
        _wake_later(db, rule_set, account_id, woken_by, depth, chosen)
        return None
    waiting = db.execute(
        text(
            f"SELECT id, args FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE queueing_lock = :queueing_lock AND status = 'todo' FOR UPDATE"
        ),
        {"queueing_lock": _wake_queueing_lock(rule_set.id, account_id, chosen)},
    ).one_or_none()
    # One the worker takes meanwhile queues a run that has nothing left to do.
    if waiting is not None and cancel_job(db, waiting.id) and waiting.args["depth"] > depth:
        woken_by, depth = waiting.args["woken_by"], waiting.args["depth"]
    return _queue_woken(db, rule_set, account_id, woken_by, depth, "arrival", chosen)


def queue_woken_run(
    db: Session,
    rule_set_id: int,
    account_id: int,
    *,
    woken_by: int | None,
    depth: int,
    chosen: Sequence[str] | None = None,
) -> int | None:
    """Queue the run a mark woke, once it waited (the caller commits), if the rule set is still
    ``automatic`` and runnable on the account (on its folder ``chosen`` there, for a rule set on
    chosen folders). The run's id, None when none was queued."""
    statement = runnable_rule_sets("automatic").where(
        RuleSet.id == rule_set_id, AccountFilterSettings.account_id == account_id
    )
    if chosen is not None:
        statement = statement.where(RuleSetFolder.folder == list(chosen))
    row = db.execute(statement.limit(1)).first()
    if row is None or (chosen is None and row[2] is not None):
        return None
    return _queue_woken(db, row[0], account_id, woken_by, depth, "mark", chosen)


def _queue_woken(
    db: Session,
    rule_set: RuleSet,
    account_id: int,
    woken_by: int | None,
    depth: int,
    change: Literal["arrival", "mark"],
    chosen: Sequence[str] | None = None,
) -> int | None:
    """Queue the run of ``rule_set`` that ``change`` asked for, or that a run did (``depth`` past
    0: its cause is ``rule_set``)."""
    woken_by = _locked_run(db, woken_by)
    cause: RunCause = "rule_set" if depth > 0 else change
    run_id = queue_run(
        db,
        rule_set,
        account_id,
        "automatic",
        cause=cause,
        woken_by=woken_by,
        depth=depth,
        chosen=chosen,
    )
    if run_id is None:
        _deepen_run(db, rule_set.id, account_id, woken_by, depth, chosen)
    return run_id


def _locked_run(db: Session, run_id: int | None) -> int | None:
    """``run_id``, kept from being pruned until the transaction ends; None when it is gone."""
    if run_id is None:
        return None
    return db.scalar(
        select(FilterRun.id)
        .where(FilterRun.id == run_id)
        .with_for_update(read=True, key_share=True)
    )


def _wake_queueing_lock(
    rule_set_id: int, account_id: int, chosen: Sequence[str] | None = None
) -> str:
    return f"wake_rule_set:{rule_set_id}:{account_id}{_chosen_key(chosen)}"


def _wake_later(
    db: Session,
    rule_set: RuleSet,
    account_id: int,
    woken_by: int | None,
    depth: int,
    chosen: Sequence[str] | None = None,
) -> None:
    """Queue ``wake_rule_set`` ``MARK_WAIT`` from now, one waiting per rule set and account: one
    that waits keeps its time. Without the mailbox's lock, as ``send_draft``: waiting, it would
    hold back every later job of the mailbox. Nothing while a run waits: it reads the mark."""
    run_waits = db.scalar(
        text(
            f"SELECT EXISTS (SELECT FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE queueing_lock = :queueing_lock AND status = 'todo')"
        ),
        {"queueing_lock": rule_set_queueing_lock(rule_set.id, account_id, chosen)},
    )
    if run_waits:
        _deepen_run(db, rule_set.id, account_id, woken_by, depth, chosen)
        return
    queueing_lock = _wake_queueing_lock(rule_set.id, account_id, chosen)
    try:
        with db.begin_nested():
            _defer(
                db,
                WAKE_RULE_SET,
                lock=None,
                queueing_lock=queueing_lock,
                schedule_at=datetime.now(UTC) + MARK_WAIT,
                arguments={
                    "rule_set_id": rule_set.id,
                    "account_id": account_id,
                    "woken_by": woken_by,
                    "depth": depth,
                    **({} if chosen is None else {"chosen": list(chosen)}),
                },
            )
    except AlreadyEnqueued:
        if depth == 0:
            return
        deepen = text(
            f"UPDATE {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " SET args = args || :deeper WHERE queueing_lock = :queueing_lock"
            " AND status = 'todo' AND (args->>'depth')::int < :depth"
        ).bindparams(bindparam("deeper", type_=JSONB))
        deeper = {"woken_by": woken_by, "depth": depth}
        # A trigger on the jobs with a time names its table unqualified.
        with procrastinate_sql(db):
            db.execute(deepen, {"deeper": deeper, "queueing_lock": queueing_lock, "depth": depth})


def _deepen_run(
    db: Session,
    rule_set_id: int,
    account_id: int,
    woken_by: int | None,
    depth: int,
    chosen: Sequence[str] | None = None,
) -> None:
    """The run of the rule set waiting on the account takes ``depth`` when that is deeper: it also
    does what ``woken_by`` asked for, so a chain through it ends all the same; an automatic one
    then names that run as its cause, a scheduled one or a Run now keeps its own."""
    if depth == 0:
        return
    woken_by = _locked_run(db, woken_by)
    waiting = text(
        f"SELECT (args->>'run_id')::bigint FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE queueing_lock = :queueing_lock AND status = 'todo'"
    )
    lock = rule_set_queueing_lock(rule_set_id, account_id, chosen)
    run_id = db.scalar(waiting, {"queueing_lock": lock})
    db.execute(
        update(FilterRun)
        .where(FilterRun.id == run_id, FilterRun.depth < depth)
        .values(
            depth=depth,
            woken_by=woken_by,
            cause=case(
                (FilterRun.cause.in_(("arrival", "mark")), "rule_set"), else_=FilterRun.cause
            ),
        )
    )
