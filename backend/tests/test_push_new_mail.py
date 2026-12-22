"""New mail pushed to the user's devices: what the index's sync records, how long it waits for the
filter runs its arrival woke, where it is looked for once they ended, and what is pushed of it.
The server is a fake (``FakeServer``); the runs' ends and moves are written as they leave the
database. ``test_push_new_mail_mail`` runs the real thing on Dovecot."""

from __future__ import annotations

import ipaddress
import logging
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import delete, select, text, update

from mailroom.accounts.store import load_accounts, user_store
from mailroom.filters.changes import Changes, wake_in
from mailroom.filters.own import message_id_hash, record
from mailroom.filters.wake import Cause
from mailroom.mail.index import sync as index_sync
from mailroom.mail.notifications import set_folders
from mailroom.models import (
    FilterRun,
    MailIndexMessage,
    MutedThread,
    OwnChange,
    PushCandidate,
    RuleSet,
    TransferLedger,
)
from mailroom.push import endpoints, new_mail
from mailroom.push.messages import payload_for
from mailroom.push.new_mail import MAX_AGE, MAX_WAIT, SETTLE_FALLBACK, SHOWN, STALE, naming_account
from mailroom.push.payload import encoded, for_device
from mailroom.push.vapid import PUSH_CONTACT_ENV
from mailroom.worker import rule_folders, tasks
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.context import WorkerContext
from mailroom.worker.rule_folders import check_rule_folders
from mailroom.worker.runs import close_interrupted_runs
from mailroom_core.mail import MessageRef, format_ref
from mailroom_core.render import Address
from tests.test_filter_runner import add_account, queued_run, set_job_status
from tests.test_mail_index_rows import message
from tests.test_mail_index_sync import FakeServer, jobs
from tests.test_mail_index_writes import folder as index_folder
from tests.test_push_sender import PUBLIC, SUBKEY, Browser, PushService, device
from tests.test_wake_on_actions import automatic
from tests.test_wake_on_sync import StatusServer, clear

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom.worker.context import Mailboxes
    from mailroom_core.config import AccountConfig
    from mailroom_core.mail import IndexedMessage

pytestmark = pytest.mark.integration

VALIDITY = 7
NOW = datetime(2026, 11, 20, 12, tzinfo=UTC)
ADA = Address("Ada Lovelace", "ada@example.org")
SUBJECT = "Notes on the analytical engine"
ALL_MAIL = "[Gmail]/All Mail"


@pytest.fixture(autouse=True)
def _every_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MAILROOM_FEATURES", raising=False)


@pytest.fixture
def account(user_client: TestClient) -> int:
    return add_account(user_client)


@pytest.fixture
def phone(db_session: Session, user: User) -> Browser:
    """A device of the user's: without one nothing is recorded."""
    browser = Browser()
    device(db_session, user, browser)
    return browser


class Server(FakeServer):
    """A folder on the server whose messages carry a sender, a subject and a Message-ID."""

    def __init__(self) -> None:
        super().__init__((), VALIDITY)
        self.letters: dict[int, dict[str, Any]] = {}

    def fetched(self, *args: Any, **kwargs: Any) -> list[IndexedMessage]:
        return [
            replace(each, **self.letters[each.uid]) for each in super().fetched(*args, **kwargs)
        ]

    def arrive(
        self,
        uid: int,
        *,
        message_id: str | None = None,
        flags: frozenset[str] = frozenset(),
        received: datetime = NOW,
        **letter: Any,
    ) -> None:
        """New mail: its UIDNEXT moves past it."""
        self.uids = (*self.uids, uid)
        self.flags[uid] = flags
        self.letters[uid] = {
            "message_id": message_id or f"<m{uid}@example.org>",
            "sender": (ADA,),
            "subject": f"{SUBJECT} {uid}",
            "received": received,
        } | letter
        uid_next = max(self.uids) + 1

        def context() -> SimpleNamespace:
            return SimpleNamespace(
                uid_validity=self.uid_validity, uid_next=uid_next, highest_modseq=None
            )

        self.context = context  # type: ignore[method-assign]


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Server:
    fake = Server()
    monkeypatch.setattr(index_sync, "plan_index", fake.plan)
    monkeypatch.setattr(index_sync, "flags_of", fake.every_flag)
    monkeypatch.setattr(index_sync, "indexed_messages", fake.fetched)
    monkeypatch.setattr(index_sync, "BATCH_PAUSE_SECONDS", 0)
    return fake


def public_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    """The push service's host resolves to a public address (``test_push_sender``'s)."""
    monkeypatch.setattr(endpoints, "resolve", lambda _host: [ipaddress.ip_address(PUBLIC)])
    monkeypatch.delenv(endpoints.PUSH_SERVICE_HOSTS_ENV, raising=False)
    monkeypatch.setenv(PUSH_CONTACT_ENV, "https://mail.example.org")


def indexed(db: Session, user: User, account: int, path: str = "INBOX") -> int:
    """An indexed folder its last pass left empty: what comes next is new mail."""
    return index_folder(db, user, account, path, uid_next=1)


def sync(
    db: Session, server: Server, user: User, account: int, folder_id: int, now: datetime = NOW
) -> None:
    index_sync.sync_folder(db, server.connections(), user.id, account, folder_id, now=now)


def candidates(db: Session) -> list[PushCandidate]:
    db.expire_all()
    return list(db.scalars(select(PushCandidate).order_by(PushCandidate.id)))


def pushes(db: Session) -> list[dict[str, Any]]:
    """What the queued ``send_push`` jobs push."""
    return [job["push"] for job in jobs(db, tasks.SEND_PUSH)]


def nothing(*_args: object) -> list[IndexedMessage]:
    raise AssertionError("no fetch expected")


def settle(
    db: Session, user: User, account: int, now: datetime | None = None, fetch: Any = nothing
) -> list[dict[str, Any]]:
    new_mail.settle(db, user.id, account, fetch, now=now)
    return pushes(db)


def ref(account: int, path: str, uid: int) -> str:
    return format_ref(MessageRef(account, path, VALIDITY, uid))


def shown(account: int, path: str, uid: int, folder: str | None = None) -> dict[str, Any]:
    return {"kind": "new_mail", "ref": ref(account, path, uid), "folder": folder or path}


def open_runs(db: Session) -> list[int]:
    db.expire_all()
    return list(
        db.scalars(select(FilterRun.id).where(FilterRun.finished_at.is_(None)).order_by("id"))
    )


def finish(db: Session, *run_ids: int) -> None:
    """The runs ended (``execute_run``'s record), each settling what waited for it."""
    now = datetime.now(UTC)
    db.execute(
        update(FilterRun).where(FilterRun.id.in_(run_ids)).values(started_at=now, finished_at=now)
    )
    db.commit()


def drop_jobs(db: Session, name: str) -> None:
    # procrastinate's triggers name its tables unqualified.
    with tasks.procrastinate_sql(db):
        db.execute(
            text(f"DELETE FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs WHERE task_name = :name"),
            {"name": name},
        )
    db.commit()


def move(db: Session, user: User, source: int, uid: int, destination: int, new_uid: int) -> None:
    """What a run's move leaves on the index once the folders are synced again."""
    row = db.scalar(
        select(MailIndexMessage).where(
            MailIndexMessage.folder_id == source, MailIndexMessage.uid == uid
        )
    )
    assert row is not None
    copy = message(
        destination,
        user.id,
        new_uid,
        received=row.received,
        message_id=row.message_id,
        sender=row.sender,
        subject=row.subject,
        flags=row.flags,
    )
    db.execute(
        delete(MailIndexMessage).where(
            MailIndexMessage.folder_id == source, MailIndexMessage.uid == uid
        )
    )
    db.add(copy)
    db.commit()


# Recorded, and pushed at once without a run to wait for


def test_without_a_rule_set_new_mail_in_inbox_is_pushed_at_once(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)

    [candidate] = candidates(db_session)
    assert (candidate.folder, candidate.uid, candidate.awaited) == ("INBOX", 1, [])
    assert candidate.message_id_hash == message_id_hash("<m1@example.org>")
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL) == [{"user_id": user.id, "account_id": account}]
    assert settle(db_session, user, account) == [shown(account, "INBOX", 1)]
    assert [each.state for each in candidates(db_session)] == ["done"]


def test_nothing_is_recorded_for_a_user_without_a_device(
    db_session: Session, user: User, account: int, server: Server
) -> None:
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    assert candidates(db_session) == []


def test_with_run_filters_off_nothing_waits(
    user_client: TestClient,
    db_session: Session,
    user: User,
    server: Server,
    phone: Browser,
) -> None:
    off = add_account(user_client, run_filters=False)
    automatic(user_client, off)
    inbox = indexed(db_session, user, off)
    server.arrive(1)
    sync(db_session, server, user, off, inbox)
    assert open_runs(db_session) == []
    assert [each.awaited for each in candidates(db_session)] == [[]]
    assert settle(db_session, user, off) == [shown(off, "INBOX", 1)]


def test_mail_read_old_moved_by_the_app_or_on_a_first_sync_is_not_recorded(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    """Read already; older than a day on its server (imported, or moved from elsewhere); moved
    there by the web or an agent; brought back from snooze (the ledger's); found by a first sync,
    which tells no mail apart as new: none is new mail."""
    automatic(user_client, account)
    clear(db_session)
    first = index_folder(db_session, user, account, "Lists", uid_validity=None)
    server.arrive(1)
    sync(db_session, server, user, account, first)
    assert candidates(db_session) == []

    inbox = indexed(db_session, user, account)
    server.uids, server.flags, server.letters = (), {}, {}
    server.arrive(1, flags=frozenset({"\\Seen"}))
    server.arrive(2, received=NOW - MAX_AGE - timedelta(minutes=1))
    server.arrive(3, message_id="<moved@example.org>")
    server.arrive(4)
    moved = Changes()
    moved.arrive(account, "INBOX", message_ids=["<moved@example.org>"])
    record(db_session, user.id, moved, by=None)
    db_session.add(
        TransferLedger(
            user_id=user.id, account_id=account, folder="INBOX", uid_validity=VALIDITY, uid=4
        )
    )
    db_session.commit()
    sync(db_session, server, user, account, inbox)
    assert candidates(db_session) == []


def test_mail_the_web_moved_out_of_spam_is_not_recorded_without_filters(
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ "Not spam" on an account with no automatic rule set, the filters feature off: the app's
    own arrival is kept for the push all the same, and told apart when the sync finds it."""
    monkeypatch.setenv("MAILROOM_FEATURES", "mail")
    inbox = indexed(db_session, user, account)
    not_spam = Changes()
    not_spam.arrive(account, "INBOX", message_ids=["<ham@example.org>"])
    wake_in(db_session, user.id, not_spam)
    db_session.commit()
    assert db_session.scalars(select(OwnChange.folder)).all() == ["INBOX"]
    server.arrive(1, message_id="<ham@example.org>")
    server.arrive(2)
    sync(db_session, server, user, account, inbox)
    assert [each.uid for each in candidates(db_session)] == [2]


def test_without_a_device_the_apps_own_arrivals_are_not_kept_without_filters(
    db_session: Session, user: User, account: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MAILROOM_FEATURES", "mail")
    not_spam = Changes()
    not_spam.arrive(account, "INBOX", message_ids=["<ham@example.org>"])
    wake_in(db_session, user.id, not_spam)
    assert db_session.scalars(select(OwnChange.folder)).all() == []


def test_a_uidvalidity_changed_records_nothing(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    inbox = index_folder(db_session, user, account, "INBOX", (1,), uid_next=2)
    server.uid_validity = VALIDITY + 1
    server.arrive(1)
    server.arrive(2)
    sync(db_session, server, user, account, inbox)
    assert candidates(db_session) == []


def test_the_same_message_found_again_is_recorded_once(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    """Moved by another client from INBOX to a folder the user's notifications cover, say."""
    set_folders(db_session, user.id, account, ["INBOX", "Lists"])
    inbox = indexed(db_session, user, account)
    server.arrive(1, message_id="<same@example.org>")
    sync(db_session, server, user, account, inbox)
    settle(db_session, user, account)
    lists = indexed(db_session, user, account, "Lists")
    server.uids, server.flags, server.letters = (), {}, {}
    server.arrive(1, message_id="<same@example.org>")
    sync(db_session, server, user, account, lists)
    assert [each.folder for each in candidates(db_session)] == ["INBOX"]


# Settling: the runs the arrival woke, and those they woke


def test_a_candidate_waits_for_the_runs_its_arrival_woke_and_their_chain(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    shop = automatic(user_client, account)
    clear(db_session)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    [woken] = open_runs(db_session)
    [candidate] = candidates(db_session)
    assert candidate.awaited == [woken]
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL) == []
    [later] = jobs(db_session, tasks.SETTLE_NEW_MAIL_LATER)
    assert later == {"user_id": user.id, "account_id": account}

    assert settle(db_session, user, account) == []  # its run is still open
    # The run ended, having woken another (its move concerned it).
    chained = FilterRun(
        rule_set_id=shop, account_id=account, trigger="automatic", dry_run=False, woken_by=woken
    )
    db_session.add(chained)
    finish(db_session, woken)
    assert settle(db_session, user, account) == []
    # That one ended, a mark it made waiting to queue a run.
    rule_set = db_session.get(RuleSet, shop)
    assert rule_set is not None
    drop_jobs(db_session, tasks.RUN_RULE_SET)  # the runs' jobs went with them
    tasks.wake(db_session, rule_set, account, arrived=False, by=Cause(chained.id, 0, 1))
    finish(db_session, chained.id)
    assert [job["woken_by"] for job in jobs(db_session, tasks.WAKE_RULE_SET)] == [chained.id]
    assert settle(db_session, user, account) == []
    drop_jobs(db_session, tasks.WAKE_RULE_SET)  # its run queued, and ended
    assert settle(db_session, user, account) == [shown(account, "INBOX", 1)]


def test_a_run_that_started_before_the_arrival_is_not_waited_for(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    """One already running may not see it: its arrival queues another, which is."""
    shop = automatic(user_client, account)
    clear(db_session)
    running = queued_run(user_client, shop)
    set_job_status(db_session, running, "doing")
    db_session.execute(
        update(FilterRun).where(FilterRun.id == running).values(started_at=datetime.now(UTC))
    )
    db_session.commit()
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    [woken] = [run_id for run_id in open_runs(db_session) if run_id != running]
    assert [each.awaited for each in candidates(db_session)] == [[woken]]
    finish(db_session, woken)
    assert settle(db_session, user, account) == [shown(account, "INBOX", 1)]


def test_a_run_waiting_when_the_mail_arrived_is_waited_for(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    """Its arrival queues none: the run waiting reads it."""
    shop = automatic(user_client, account)
    clear(db_session)
    waiting = queued_run(user_client, shop)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    assert open_runs(db_session) == [waiting]
    assert [each.awaited for each in candidates(db_session)] == [[waiting]]
    finish(db_session, waiting)
    assert settle(db_session, user, account) == [shown(account, "INBOX", 1)]


def test_after_a_run_the_account_is_settled_behind_the_syncs_it_queued(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    sync_job = text(
        f"SELECT id, lock, priority FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE task_name = :name AND status = 'todo'"
    )
    db_session.add(
        PushCandidate(
            user_id=user.id, account_id=account, folder="INBOX", uid_validity=VALIDITY, uid=1
        )
    )
    db_session.commit()
    folder_id = indexed(db_session, user, account)
    tasks.queue_folder_sync(db_session, user.id, account, folder_id)
    new_mail.after_run(db_session, user.id)
    [synced] = db_session.execute(sync_job, {"name": tasks.SYNC_FOLDER}).all()
    [settled] = db_session.execute(sync_job, {"name": tasks.SETTLE_NEW_MAIL}).all()
    assert settled.lock == synced.lock == tasks.mailbox_lock(user.id, account)
    assert (settled.priority, settled.id > synced.id) == (synced.priority, True)
    # Asked again behind a sync queued meanwhile, it goes to the back.
    tasks.queue_folder_sync(db_session, user.id, account, indexed(db_session, user, account, "B"))
    new_mail.after_run(db_session, user.id)
    ids = [row.id for row in db_session.execute(sync_job, {"name": tasks.SYNC_FOLDER})]
    [again] = db_session.execute(sync_job, {"name": tasks.SETTLE_NEW_MAIL}).all()
    assert again.id > max(ids)


def test_the_fallback_settles_what_a_run_that_died_left_waiting(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    mailboxes: Mailboxes,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The worker stopped during the run: its next start closes it, and no ``after_run`` comes.
    The fallback, ``SETTLE_FALLBACK`` after the arrival, queues the account's settling."""
    automatic(user_client, account)
    clear(db_session)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    before = datetime.now(UTC)
    sync(db_session, server, user, account, inbox)
    [run_id] = open_runs(db_session)
    scheduled = db_session.execute(
        text(
            f"SELECT lock, scheduled_at FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE task_name = :name"
        ),
        {"name": tasks.SETTLE_NEW_MAIL_LATER},
    ).one()
    assert scheduled.lock is None  # waiting, it holds back no job of the mailbox
    assert before + SETTLE_FALLBACK <= scheduled.scheduled_at <= datetime.now(UTC) + SETTLE_FALLBACK
    set_job_status(db_session, run_id, "failed")
    assert close_interrupted_runs(db_session) == [run_id]

    monkeypatch.setattr(tasks, "worker_context", lambda: WorkerContext(sessions, mailboxes, SUBKEY))
    tasks.settle_new_mail_later(user.id, account)
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL) == [{"user_id": user.id, "account_id": account}]
    tasks.settle_new_mail(user.id, account)
    assert pushes(db_session) == [shown(account, "INBOX", 1)]


def test_a_settle_failing_midway_is_tried_again_and_old_mail_is_never_pushed(
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    drop_jobs(db_session, tasks.SETTLE_NEW_MAIL_LATER)

    def broken(*_args: object) -> int:
        raise RuntimeError

    monkeypatch.setattr(new_mail, "_push", broken)
    with pytest.raises(RuntimeError):
        new_mail.settle(db_session, user.id, account, nothing)
    db_session.rollback()
    # Queued with the first commit: the fallback comes again.
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL_LATER) == [
        {"user_id": user.id, "account_id": account}
    ]
    assert [each.state for each in candidates(db_session)] == ["waiting"]
    monkeypatch.undo()
    late = datetime.now(UTC) + STALE + timedelta(seconds=1)
    assert settle(db_session, user, account, now=late) == []
    assert [each.state for each in candidates(db_session)] == ["done"]


def test_a_run_waiting_from_a_deeper_chain_that_the_chain_concerns_is_waited_for(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    """The run the arrival woke moves the mail to Archive, whose rule set has a run waiting
    already, deeper in another chain: it takes no ``woken_by`` from that move, yet may move the
    mail on."""
    automatic(user_client, account)
    archive_rules = automatic(user_client, account, folder=["Archive"])
    clear(db_session)
    waiting = queued_run(user_client, archive_rules)
    db_session.execute(update(FilterRun).where(FilterRun.id == waiting).values(depth=2))
    db_session.commit()
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    [woken] = [run_id for run_id in open_runs(db_session) if run_id != waiting]
    moved = Changes()
    moved.arrive(account, "Archive", message_ids=["<m1@example.org>"])
    record(db_session, user.id, moved, by=Cause(woken, 0, 1))
    finish(db_session, woken)
    assert settle(db_session, user, account) == []
    [candidate] = candidates(db_session)
    assert candidate.awaited == [woken, waiting]
    finish(db_session, waiting)
    assert settle(db_session, user, account) == [shown(account, "INBOX", 1)]


def test_a_candidate_is_settled_after_the_longest_wait_with_its_run_still_open(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    automatic(user_client, account)
    clear(db_session)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    assert settle(db_session, user, account) == []
    # Still waiting: the fallback is queued again.
    assert len(jobs(db_session, tasks.SETTLE_NEW_MAIL_LATER)) == 1
    late = datetime.now(UTC) + MAX_WAIT + timedelta(seconds=1)
    assert settle(db_session, user, account, now=late) == [shown(account, "INBOX", 1)]


# At send: where it is now


@pytest.fixture
def ran(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> tuple[int, int]:
    """New mail in INBOX woke a run, which ended: INBOX's index folder and the run."""
    automatic(user_client, account)
    clear(db_session)
    inbox = indexed(db_session, user, account)
    server.arrive(1, message_id="<moved@example.org>")
    sync(db_session, server, user, account, inbox)
    [run_id] = open_runs(db_session)
    finish(db_session, run_id)
    return inbox, run_id


def test_moved_by_a_run_into_a_chosen_folder_it_is_pushed_from_there(
    db_session: Session, user: User, account: int, ran: tuple[int, int]
) -> None:
    inbox, _ = ran
    set_folders(db_session, user.id, account, ["INBOX", "Archive"])
    archive = indexed(db_session, user, account, "Archive")
    move(db_session, user, inbox, 1, archive, 40)
    assert settle(db_session, user, account) == [shown(account, "Archive", 40)]


@pytest.mark.parametrize("sent_read", [True, False])
def test_mail_sent_to_oneself_is_pushed_from_where_the_run_moved_it_not_from_sent(
    db_session: Session, user: User, account: int, ran: tuple[int, int], sent_read: bool
) -> None:
    """The sender's own copy in Sent has the same Message-ID and arrival time, and a higher UID:
    the copy the run moved is the one pushed, whether the Sent copy is read or not."""
    inbox, run_id = ran
    set_folders(db_session, user.id, account, ["INBOX", "Archive", "Sent"])
    archive = indexed(db_session, user, account, "Archive")
    sent = indexed(db_session, user, account, "Sent")
    arrived = db_session.scalar(
        select(MailIndexMessage).where(
            MailIndexMessage.folder_id == inbox, MailIndexMessage.uid == 1
        )
    )
    assert arrived is not None
    db_session.add(
        message(
            sent,
            user.id,
            99,
            received=arrived.received,
            message_id=arrived.message_id,
            flags=["\\Seen"] if sent_read else [],
        )
    )
    moved = Changes()
    moved.arrive(account, "Archive", message_ids=["<moved@example.org>"])
    record(db_session, user.id, moved, by=Cause(run_id, 0, 1))
    move(db_session, user, inbox, 1, archive, 40)
    assert settle(db_session, user, account) == [shown(account, "Archive", 40)]


def test_moved_by_a_run_into_a_folder_not_chosen_it_is_not_pushed(
    db_session: Session, user: User, account: int, ran: tuple[int, int]
) -> None:
    inbox, _ = ran
    archive = indexed(db_session, user, account, "Archive")
    move(db_session, user, inbox, 1, archive, 40)
    assert settle(db_session, user, account) == []
    assert [each.state for each in candidates(db_session)] == ["done"]


def test_moved_through_a_chain_it_is_pushed_once_from_its_last_folder(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    ran: tuple[int, int],
    server: Server,
) -> None:
    """INBOX to Archive, then Archive's own rule set on to Lists: Archive's sync finds the run's
    arrival, which wakes that rule set and is no candidate of its own."""
    inbox, run_id = ran
    set_folders(db_session, user.id, account, ["INBOX", "Archive", "Lists"])
    archive = indexed(db_session, user, account, "Archive")
    automatic(user_client, account, folder=["Archive"])
    moved = Changes()
    moved.arrive(account, "Archive", message_ids=["<moved@example.org>"])
    record(db_session, user.id, moved, by=Cause(run_id, 0, 1))
    db_session.execute(
        delete(MailIndexMessage).where(
            MailIndexMessage.folder_id == inbox, MailIndexMessage.uid == 1
        )
    )
    db_session.commit()
    server.uids, server.flags, server.letters = (), {}, {}
    server.arrive(1, message_id="<moved@example.org>")
    sync(db_session, server, user, account, archive)
    assert len(candidates(db_session)) == 1
    [second] = open_runs(db_session)
    assert settle(db_session, user, account) == []  # the run it woke is open
    lists = indexed(db_session, user, account, "Lists")
    move(db_session, user, archive, 1, lists, 9)
    finish(db_session, second)
    assert settle(db_session, user, account) == [shown(account, "Lists", 9)]
    assert settle(db_session, user, account) == [shown(account, "Lists", 9)]  # once


def test_moved_by_a_run_into_a_chosen_folder_off_the_index_it_is_fetched_there(
    db_session: Session, user: User, account: int, ran: tuple[int, int]
) -> None:
    """Among the UIDs the run moved there (COPYUID), at most ``MAX_FOLLOW``, by its Message-ID."""
    inbox, run_id = ran
    set_folders(db_session, user.id, account, ["INBOX", "Off"])
    db_session.execute(
        delete(MailIndexMessage).where(
            MailIndexMessage.folder_id == inbox, MailIndexMessage.uid == 1
        )
    )
    landed = Changes()
    landed.arrive(account, "Off", 2, refs=[ref(account, "Off", 30), ref(account, "Off", 31)])
    record(db_session, user.id, landed, by=Cause(run_id, 0, 1))
    db_session.commit()
    asked: list[tuple[Any, ...]] = []
    fake = Server()

    def fetch(account_id: int, folder: str, uids: Sequence[int], validity: int) -> Any:
        asked.append((account_id, folder, sorted(uids), validity))
        fake.uids = tuple(uids)
        fake.letters = {
            uid: {"message_id": f"<{uid}@x>", "sender": (ADA,), "subject": SUBJECT, "snippet": "Hi"}
            for uid in uids
        }
        fake.letters[30]["message_id"] = "<moved@example.org>"
        return fake.fetched(None, account_id, folder, uids, uid_validity=validity)

    [candidate] = candidates(db_session)
    [push] = settle(db_session, user, account, fetch=fetch)
    assert push == shown(account, "Off", 30) | {"candidate": candidate.id}
    assert asked == [(account, "Off", [30, 31], VALIDITY)]
    # Its sender, subject and preview, as fetched, kept on the candidate for the push.
    payload = payload_for(db_session, user.id, push)
    assert payload is not None
    assert (payload.title, payload.body, payload.data["preview"]) == (ADA.name, SUBJECT, "Hi")


def test_mail_read_before_settling_or_of_a_muted_thread_is_not_pushed(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    """A muted conversation stays quiet even with Run filters off, which leaves its mail
    unread."""
    db_session.add(
        MutedThread(user_id=user.id, account_id=account, message_ids=["<root@example.org>"])
    )
    db_session.commit()
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    server.arrive(2, in_reply_to="<root@example.org>")
    server.arrive(3)
    sync(db_session, server, user, account, inbox)
    db_session.execute(
        update(MailIndexMessage)
        .where(MailIndexMessage.folder_id == inbox, MailIndexMessage.uid == 1)
        .values(flags=["\\Seen"])
    )
    db_session.commit()
    assert settle(db_session, user, account) == [shown(account, "INBOX", 3)]


def test_mail_sorted_by_the_server_into_a_chosen_folder_is_pushed_from_there(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    set_folders(db_session, user.id, account, ["INBOX", "Lists"])
    lists = indexed(db_session, user, account, "Lists")
    elsewhere = indexed(db_session, user, account, "Elsewhere")
    server.arrive(1)
    sync(db_session, server, user, account, lists)
    server.uids, server.flags, server.letters = (), {}, {}
    server.arrive(2)
    sync(db_session, server, user, account, elsewhere)  # covered by no choice nor rule set
    assert [each.folder for each in candidates(db_session)] == ["Lists"]
    assert settle(db_session, user, account) == [shown(account, "Lists", 1)]


def test_a_copy_in_another_account_is_not_pushed_for_this_one(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
) -> None:
    other = add_account(user_client, "home")
    inbox = indexed(db_session, user, account)
    server.arrive(1, message_id="<copied@example.org>")
    sync(db_session, server, user, account, inbox)
    elsewhere = indexed(db_session, user, other)
    move(db_session, user, inbox, 1, elsewhere, 8)
    assert settle(db_session, user, account) == []


def test_mail_the_server_sorts_into_a_chosen_folder_off_the_index_is_pushed(
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The rule folders' check watches it: a first look reads where it stands, the next records
    its new mail (the newest few fetched), pushed with its sender and subject."""
    set_folders(db_session, user.id, account, ["INBOX", "Lists"])
    indexed(db_session, user, account)
    lists = Server()
    asked: list[list[int]] = []

    def fetched(_c: object, account_id: int, folder: str, uids: Sequence[int], **kw: Any) -> Any:
        asked.append(list(uids))
        return lists.fetched(None, account_id, folder, uids, **kw)

    monkeypatch.setattr(rule_folders, "indexed_messages", fetched)
    status = StatusServer()
    status.folders = {"INBOX": ("inbox", 1, VALIDITY, None), "Lists": (None, 5, VALIDITY, None)}

    def check() -> None:
        check_rule_folders(db_session, status.mailboxes(mailboxes), user.id, account)

    recent = datetime.now(UTC)
    for uid in (1, 2, 3, 4):
        lists.arrive(uid, received=recent)
    check()
    assert (status.asked, asked, candidates(db_session)) == (["Lists"], [], [])

    lists.arrive(5, received=recent)
    lists.arrive(6, received=recent, flags=frozenset({"\\Seen"}))
    lists.arrive(7, received=recent - MAX_AGE - timedelta(minutes=1))
    lists.arrive(8, received=recent)
    status.folders["Lists"] = (None, 9, VALIDITY, None)
    check()
    assert asked == [[5, 6, 7, 8]]
    assert [(each.folder, each.uid) for each in candidates(db_session)] == [
        ("Lists", 5),
        ("Lists", 8),
    ]
    first, second = candidates(db_session)

    def fetch(account_id: int, folder: str, uids: Sequence[int], validity: int) -> Any:
        return lists.fetched(None, account_id, folder, uids, uid_validity=validity)

    pushed = settle(db_session, user, account, fetch=fetch)
    assert pushed == [
        shown(account, "Lists", 8) | {"candidate": second.id},
        shown(account, "Lists", 5) | {"candidate": first.id},
    ]
    payload = payload_for(db_session, user.id, pushed[0])
    assert payload is not None
    assert (payload.title, payload.body) == (ADA.name, f"{SUBJECT} 8")
    # Found again by the next check: no new UID, nothing more.
    check()
    assert len(candidates(db_session)) == 2


def test_a_folder_off_the_index_is_not_watched_without_a_device(
    db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    set_folders(db_session, user.id, account, ["INBOX", "Lists"])
    indexed(db_session, user, account)
    status = StatusServer()
    status.folders = {"Lists": (None, 5, VALIDITY, None)}
    check_rule_folders(db_session, status.mailboxes(mailboxes), user.id, account)
    assert status.asked == []
    assert tasks.push_watched_accounts(db_session) == []


def test_on_gmail_all_mail_s_new_mail_stands_in_its_labels_folders(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    set_folders(db_session, user.id, account, ["INBOX", "Work"])
    all_mail = indexed(db_session, user, account, ALL_MAIL)
    server.labels = {1: ("\\Inbox",), 2: ("Work",), 3: ("\\Sent",), 4: ("Other",)}
    for uid in (1, 2, 3, 4):
        server.arrive(uid, gmail_message_id=900 + uid, gmail_labels=server.labels[uid])
    sync(db_session, server, user, account, all_mail)
    assert sorted(each.gm_msgid for each in candidates(db_session)) == [901, 902]
    assert settle(db_session, user, account) == [
        shown(account, ALL_MAIL, 1, "INBOX"),
        shown(account, ALL_MAIL, 2, "Work"),
    ]


def test_a_snoozed_message_brought_back_is_pushed_once(
    db_session: Session, user: User, account: int, phone: Browser
) -> None:
    inbox = index_folder(db_session, user, account, "INBOX", ())
    db_session.add(
        message(inbox, user.id, 5, message_id="<plans@example.org>", received=NOW - MAX_AGE * 3)
    )
    db_session.commit()
    assert new_mail.record_returned(
        db_session, user.id, account, [ref(account, "INBOX", 5)], "<plans@example.org>"
    )
    db_session.commit()
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL) == [{"user_id": user.id, "account_id": account}]
    assert settle(db_session, user, account) == [shown(account, "INBOX", 5)]
    assert settle(db_session, user, account) == [shown(account, "INBOX", 5)]


# What is pushed


def test_past_three_messages_of_a_folder_one_push_says_how_many(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    inbox = indexed(db_session, user, account)
    for uid in range(1, 6):
        server.arrive(uid, received=NOW + timedelta(minutes=uid))
    sync(db_session, server, user, account, inbox)
    found = settle(db_session, user, account)
    assert found == [
        *(shown(account, "INBOX", uid) for uid in (5, 4, 3)),
        {"kind": "new_mail_summary", "account": account, "folder": "INBOX", "count": 5},
    ]
    assert len(found) == SHOWN + 1
    summary = payload_for(db_session, user.id, found[-1])
    assert summary is not None
    assert (summary.title, summary.data["count"]) == ("5 new messages", 5)
    assert summary.tag == f"mailroom:{account}:INBOX"
    assert summary.url == f"/mail?account={account}&folder=INBOX"


def test_the_payload_is_read_from_the_index_when_the_push_goes(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    inbox = indexed(db_session, user, account)
    server.arrive(1, snippet="Lunch tomorrow?")
    sync(db_session, server, user, account, inbox)
    [push] = settle(db_session, user, account)
    payload = payload_for(db_session, user.id, push)
    assert payload is not None
    text_ref = ref(account, "INBOX", 1)
    assert (payload.kind, payload.title, payload.body) == ("new_mail", ADA.name, f"{SUBJECT} 1")
    assert payload.tag == f"mailroom:{text_ref}"
    assert payload.url == f"/mail?account={account}&folder=INBOX&message={text_ref}"
    assert payload.data == {
        "account": account,
        "folder": "INBOX",
        "ref": text_ref,
        "sender": ADA.name,
        "address": ADA.address,
        "subject": f"{SUBJECT} 1",
        "preview": "Lunch tomorrow?",
        "actions": ["archive", "read"],
    }
    hidden = encoded(for_device(payload, hide_content=True))
    assert b"Ada" not in hidden
    assert SUBJECT.encode() not in hidden
    assert b"Lunch" not in hidden
    # Read meanwhile: nothing to push any more.
    db_session.execute(update(MailIndexMessage).values(flags=["\\Seen"]))
    db_session.commit()
    assert payload_for(db_session, user.id, push) is None
    # Off the index: no sender nor subject to tell.
    off = payload_for(db_session, user.id, shown(account, "Off", 3))
    assert off is not None
    assert (off.title, off.body) == ("", "")
    assert off.data == {
        "account": account,
        "folder": "Off",
        "ref": ref(account, "Off", 3),
        "actions": ["archive", "read"],
    }
    # The buttons the user chose, in their order.
    user.notification_actions = ["trash", "handled"]
    db_session.commit()
    assert payload_for(db_session, user.id, shown(account, "Off", 3)).data["actions"] == [
        "trash",
        "handled",
    ]


def test_new_mail_names_its_account_to_a_user_of_several(
    db_session: Session, user_client: TestClient, mailboxes: Mailboxes, user: User, account: int
) -> None:
    def accounts() -> Sequence[AccountConfig]:
        return load_accounts(user_store(mailboxes.engine, user.id)).settings.account

    payload = payload_for(db_session, user.id, shown(account, "Off", 3))
    assert payload is not None
    # A single account needs no telling apart.
    assert naming_account(payload, accounts()) == payload
    add_account(user_client, "home")
    # Unnamed, by its login.
    named = naming_account(payload, accounts())
    login = {"account_name": "work@example.org", "account_colour": None}
    assert named.data == {**payload.data, **login}
    changed = [each.model_copy(update={"name": "Work", "colour": "teal"}) for each in accounts()]
    named = naming_account(payload, changed)
    assert named.data == {**payload.data, "account_name": "Work", "account_colour": "teal"}
    # Neither for a device that hides content, nor from an account that is gone.
    assert for_device(named, hide_content=True).data == {}
    assert naming_account(payload, [each for each in accounts() if each.id != account]) == payload


def test_a_device_that_hides_content_gets_no_sender_or_subject(
    db_session: Session,
    sessions: sessionmaker[Session],
    mailboxes: Mailboxes,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The whole way, from the sync to the push service: no sender or subject in a log line or a
    job's arguments, and none to the device that hides content."""
    public_hosts(monkeypatch)
    hiding = Browser()
    device(db_session, user, hiding, hide_content=True, endpoint="https://fcm.googleapis.com/b")
    service = PushService(201)
    monkeypatch.setattr(tasks, "worker_context", lambda: WorkerContext(sessions, mailboxes, SUBKEY))
    monkeypatch.setattr("mailroom.push.sender.SafePost", lambda: service.post)
    caplog.set_level(logging.DEBUG)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    tasks.settle_new_mail(user.id, account)
    every_job = text(f"SELECT args::text FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs")
    queued = " ".join(db_session.scalars(every_job))
    [push] = pushes(db_session)
    tasks.send_push(user.id, push)

    browsers = zip((phone, hiding), service.requests, strict=True)
    shown_to = [browser.opened(request) for browser, request in browsers]
    assert (shown_to[0]["title"], shown_to[0]["body"]) == (ADA.name, f"{SUBJECT} 1")
    assert shown_to[1] == {
        "kind": "new_mail",
        "title": "",
        "body": "",
        "tag": f"mailroom:{ref(account, 'INBOX', 1)}",
        "url": shown_to[0]["url"],
        "hidden": True,
        "data": {},
    }
    logged = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    for secret in ("Ada", "ada@example.org", SUBJECT, "m1@example.org"):
        assert secret not in logged
        assert secret not in queued
    assert "push_new_mail_settled" in logged


def test_a_sync_whose_recording_fails_stores_its_rows_all_the_same(
    db_session: Session,
    user: User,
    account: int,
    server: Server,
    phone: Browser,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(*_args: object, **_kwargs: object) -> int:
        raise RuntimeError(SUBJECT)

    monkeypatch.setattr(new_mail, "record_arrivals", broken)
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    server.arrive(2)
    with caplog.at_level(logging.WARNING):
        sync(db_session, server, user, account, inbox)
    db_session.expire_all()
    stored = db_session.scalars(
        select(MailIndexMessage.uid).where(MailIndexMessage.folder_id == inbox)
    )
    assert sorted(stored) == [1, 2]
    assert candidates(db_session) == []
    [failed] = [r for r in caplog.records if r.getMessage() == "push_candidates_failed"]
    assert failed.__dict__["error"] == "RuntimeError"
    assert SUBJECT not in " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)


def test_candidates_go_with_their_account_and_after_a_day(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    for folder in ("INBOX", "Lists"):
        db_session.add(
            PushCandidate(user_id=user.id, account_id=account, folder=folder, uid_validity=1, uid=1)
        )
    db_session.commit()
    assert new_mail.prune(db_session, datetime.now(UTC)) == 0
    assert new_mail.prune(db_session, datetime.now(UTC) + timedelta(days=1)) == 2
    db_session.add(
        PushCandidate(user_id=user.id, account_id=account, folder="INBOX", uid_validity=1, uid=1)
    )
    db_session.commit()
    assert user_client.delete(f"/api/v1/accounts/{account}").status_code == 204
    assert candidates(db_session) == []
