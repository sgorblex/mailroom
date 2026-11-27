"""Automatic rule sets woken by what the index's sync and the check of the rule sets' folders off
the index find on the server: what others did wakes them, what Mailroom did itself does not again,
and a run's own changes keep its place in the chain."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import func, select, text, update

from mailroom.accounts.handled import store_handled_mark
from mailroom.accounts.store import AccountNotFound
from mailroom.filters import changes, own
from mailroom.filters.changes import Changes, wake_after, wake_in
from mailroom.filters.own import label_folders
from mailroom.filters.wake import MAX_DEPTH, SOME_MARK, Cause, concerns
from mailroom.mail.connections import PasswordMissing
from mailroom.mail.index import sync as index_sync
from mailroom.models import FilterRun, RuleFolderStatus, RuleSet, TransferLedger
from mailroom.worker import rule_folders
from mailroom.worker.rule_folders import check_rule_folders
from mailroom_core.mail import STAR, Folder, MailError, MessageRef, format_ref, parse_handled
from tests.test_api_filters import SHOP_SPEC
from tests.test_filter_runner import add_account, finish_jobs, queued_run, runs
from tests.test_mail_index_rows import message
from tests.test_mail_index_sync import FakeServer, jobs, run
from tests.test_mail_index_writes import folder as index_folder
from tests.test_wake import leaf
from tests.test_wake_on_actions import IF_HANDLED, IF_READ, automatic, item, later, waiting

if TYPE_CHECKING:
    from collections.abc import Iterator

    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom.worker.context import Mailboxes

VALIDITY = 7


@pytest.fixture(autouse=True)
def _every_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MAILROOM_FEATURES", raising=False)


@pytest.fixture
def account(user_client: TestClient) -> int:
    return add_account(user_client)


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> FakeServer:
    fake = FakeServer((), VALIDITY)
    monkeypatch.setattr(index_sync, "plan_index", fake.plan)
    monkeypatch.setattr(index_sync, "flags_of", fake.every_flag)
    monkeypatch.setattr(index_sync, "BATCH_PAUSE_SECONDS", 0)
    ids: dict[int, str] = {}

    def fetched(*args: Any, **kwargs: Any) -> list[Any]:
        return [
            replace(each, message_id=ids.get(each.uid)) for each in fake.fetched(*args, **kwargs)
        ]

    monkeypatch.setattr(index_sync, "indexed_messages", fetched)
    fake.message_ids = ids  # type: ignore[attr-defined]
    return fake


def synced(
    db: Session, user: User, account: int, path: str, uids: tuple[int, ...], server: FakeServer
) -> int:
    """An indexed folder holding ``uids`` as its last pass left it; the server holds them too."""
    folder_id = index_folder(db, user, account, path, uids, uid_next=max(uids) + 1)
    db.commit()
    server.uids = ()
    server.flags = {}
    arrive(server, *uids)
    return folder_id


def arrive(server: FakeServer, *uids: int, message_id: str | None = None) -> None:
    """New mail on the server: its UIDNEXT moves past it."""
    server.uids = (*server.uids, *uids)
    server.flags |= dict.fromkeys(uids, frozenset())
    if message_id is not None:
        server.message_ids.update(dict.fromkeys(uids, message_id))  # type: ignore[attr-defined]
    uid_next = max(server.uids) + 1

    def context() -> SimpleNamespace:
        return SimpleNamespace(
            uid_validity=server.uid_validity, uid_next=uid_next, highest_modseq=None
        )

    server.context = context  # type: ignore[method-assign]


def clear(db: Session) -> None:
    """Forget the runs and jobs queued so far."""
    db.execute(text("DELETE FROM app.filter_run"))
    path = db.execute(text("SELECT current_setting('search_path')")).scalar_one()
    db.execute(text(f"SET LOCAL search_path = procrastinate, {path}"))
    db.execute(text("DELETE FROM procrastinate_jobs"))
    db.execute(text(f"SET LOCAL search_path = {path}"))
    db.commit()


def test_new_mail_and_real_flag_changes_wake_what_they_concern(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    shop = automatic(user_client, account)
    read = automatic(user_client, account, IF_READ)
    folder_id = synced(db_session, user, account, "INBOX", (1, 2), server)
    # Read again as it was: nothing changed, nothing wakes.
    run(db_session, server, user, account, folder_id)
    assert (waiting(db_session), later(db_session)) == ([], [])

    server.flags[1] = frozenset({"\\Seen"})
    run(db_session, server, user, account, folder_id)
    assert (waiting(db_session), later(db_session)) == ([], [(read, account)])

    arrive(server, 3)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == sorted([(shop, account, 0), (read, account, 0)])
    assert later(db_session) == []


def test_a_first_sync_or_a_rebuild_wakes_once_and_mail_brought_back_nothing(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    """A first pass tells no mail apart as new: what came before it is woken for once."""
    made = automatic(user_client, account)
    folder_id = index_folder(db_session, user, account, "INBOX", uid_validity=None)
    db_session.commit()
    server.uids, server.flags = (), {}
    arrive(server, 1, 2)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(made, account, 0)]
    clear(db_session)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == []
    server.uid_validity = 8
    arrive(server, 3)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(made, account, 0)]
    clear(db_session)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == []

    # A snoozed message brought back, in the ledger: no new mail.
    db_session.add(
        TransferLedger(user_id=user.id, account_id=account, folder="INBOX", uid_validity=8, uid=4)
    )
    db_session.commit()
    arrive(server, 4)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == []


def test_on_gmail_a_first_pass_wakes_its_labels_folders_once(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    inbox = automatic(user_client, account)
    work = automatic(user_client, account, folder=["Work"])
    automatic(user_client, account, folder=["Other"])
    folder_id = index_folder(db_session, user, account, "[Gmail]/All Mail", uid_validity=None)
    db_session.commit()
    server.uids, server.flags = (), {}
    arrive(server, 1, 2)
    server.labels = {1: ("\\Inbox", "\\Important"), 2: ("Work",)}
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(inbox, account, 0), (work, account, 0)]


def test_what_the_web_or_an_agent_did_wakes_nothing_again(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
    server: FakeServer,
) -> None:
    """It woke what it concerns already; another client's change at the same time still wakes."""
    archive = automatic(user_client, account, folder=["Archive"])
    read = automatic(user_client, account, IF_READ, folder=["Archive"])
    folder_id = synced(db_session, user, account, "Archive", (1, 2), server)
    moved = [item(account, "INBOX", 9, destination="Archive", message_id="<a@example.org>")]
    wake_after(sessions, user.id, changes.organized(moved, []))
    wake_after(sessions, user.id, changes.organized([item(account, "Archive", 1, seen=True)], []))
    clear(db_session)

    arrive(server, 3, message_id="<a@example.org>")
    server.flags[1] = frozenset({"\\Seen"})
    run(db_session, server, user, account, folder_id)
    assert (waiting(db_session), later(db_session)) == ([], [])

    arrive(server, 4, message_id="<b@example.org>")
    server.flags[2] = frozenset({"\\Seen"})
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == sorted([(archive, account, 0), (read, account, 0)])


def run_at(db: Session, client: TestClient, rule_set_id: int, depth: int) -> int:
    """A run of the rule set, finished, at ``depth`` of its chain."""
    run_id = queued_run(client, rule_set_id)
    db.execute(
        update(FilterRun)
        .where(FilterRun.id == run_id)
        .values(depth=depth, started_at=datetime.now(UTC), finished_at=datetime.now(UTC))
    )
    finish_jobs(db)
    db.commit()
    return run_id


def test_a_run_s_changes_found_again_keep_its_place_in_the_chain(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    """Never its own rule set, nor one it woke already: one it missed (here, made since) wakes a
    place deeper."""
    own_rule_set = automatic(user_client, account, folder=["Archive"])
    back = automatic(user_client, account, folder=["Archive"])
    folder_id = synced(db_session, user, account, "Archive", (1, 2), server)
    run_id = run_at(db_session, user_client, own_rule_set, 2)
    done = Changes()
    done.arrive(account, "Archive", refs=[format_ref(MessageRef(account, "Archive", VALIDITY, 3))])
    wake_in(db_session, user.id, done, by=Cause(run_id, own_rule_set, 2))
    db_session.commit()
    assert waiting(db_session) == [(back, account, 3)]
    finish_jobs(db_session)
    db_session.execute(update(FilterRun).values(started_at=datetime.now(UTC)))
    db_session.commit()
    missed = automatic(user_client, account, folder=["Archive"])

    arrive(server, 3)
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(missed, account, 3)]
    assert [each.woken_by for each in runs(db_session, missed)] == [run_id]
    assert [each.id for each in runs(db_session, own_rule_set)] == [run_id]


def test_at_the_cap_what_the_run_did_found_again_wakes_nothing(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: FakeServer,
    caplog: pytest.LogCaptureFixture,
) -> None:
    own_rule_set = automatic(user_client, account, folder=["Archive"])
    other = automatic(user_client, account, IF_READ, folder=["Archive"])
    folder_id = synced(db_session, user, account, "Archive", (1, 2), server)
    run_id = run_at(db_session, user_client, own_rule_set, MAX_DEPTH)
    # A mark it left that its own wake missed: kept, but not woken for.
    done = Changes()
    done.mark(account, "Archive", {"\\Seen": True}, [1])
    own.record(db_session, user.id, done, by=Cause(run_id, own_rule_set, MAX_DEPTH))
    db_session.commit()

    server.flags[1] = frozenset({"\\Seen"})
    run(db_session, server, user, account, folder_id)
    assert (waiting(db_session), later(db_session)) == ([], [])
    db_session.expire_all()
    assert runs(db_session, own_rule_set)[0].chain_stopped
    assert runs(db_session, other) == []
    assert "run_chain_stopped" in caplog.text


def test_on_gmail_a_label_added_is_mail_arriving_in_its_folder(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    work = automatic(user_client, account, folder=["Work"])
    handled = automatic(user_client, account, IF_HANDLED)
    store_handled_mark(db_session, user.id, account, parse_handled("label:Done"))
    folder_id = index_folder(db_session, user, account, "[Gmail]/All Mail", uid_next=3)
    for uid in (1, 2):
        db_session.add(message(folder_id, user.id, uid, labels=["\\Inbox"], gm_msgid=uid))
    db_session.commit()
    server.uids = (1, 2)
    server.flags = dict.fromkeys((1, 2), frozenset())
    server.labels = {1: ("\\Inbox", "Work"), 2: ("\\Inbox", "Done")}

    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(work, account, 0)]
    # Handled set as its label: a mark on what INBOX holds.
    assert later(db_session) == [(handled, account)]
    assert label_folders(["\\Inbox", "\\Sent", "Work/Sub"]) == ("INBOX", "Work/Sub")


def test_a_sync_whose_wake_fails_stores_its_rows_all_the_same(
    user_client: TestClient,
    db_session: Session,
    user: User,
    account: int,
    server: FakeServer,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    automatic(user_client, account)
    folder_id = synced(db_session, user, account, "INBOX", (1,), server)

    def broken(*_args: object) -> None:
        msg = "the subject"
        raise RuntimeError(msg)

    monkeypatch.setattr(index_sync, "wake_found", broken)
    arrive(server, 2)
    run(db_session, server, user, account, folder_id)
    assert sorted(
        db_session.scalars(
            text(f"SELECT uid FROM app.mail_index_message WHERE folder_id = {folder_id}")
        )
    ) == [1, 2]
    assert "rule_set_wake_failed" in caplog.text
    assert "the subject" not in caplog.text


def test_a_mark_of_unknown_kind_concerns_what_reads_a_mark() -> None:
    def rule_set(spec: dict[str, Any], **more: Any) -> RuleSet:
        return RuleSet(**({"kind": "user", "marker": "none"} | more)), [spec]  # type: ignore[return-value]

    for spec, more, expected in [
        (IF_READ, {}, True),
        ({"criterion": {"not": leaf("is_handled")}, "action": SHOP_SPEC["action"]}, {}, True),
        (SHOP_SPEC, {}, False),
        (SHOP_SPEC, {"marker": "starred"}, True),
        (SHOP_SPEC, {"kind": "mute"}, False),
    ]:
        made, specs = rule_set(spec, **more)
        assert concerns(SOME_MARK, made, specs, STAR) is expected


# The check of the rule sets' folders off the index, over a fake server.


_SPECIAL_USE = {"sent": ("\\Sent",), "important": ("\\Important",), "flagged": ("\\Flagged",)}
"""The special-use flag a role's folder is listed with; Important has no role of its own."""


class StatusServer:
    """An account's folders as LIST and STATUS give them."""

    def __init__(self, *, gmail: bool = False) -> None:
        self.gmail = gmail
        self.folders: dict[str, tuple[str | None, int, int, int | None]] = {}
        """By path: role, UIDNEXT, UIDVALIDITY, HIGHESTMODSEQ."""
        self.asked: list[str] = []

    def listed(self, _account: int, *, with_status: Any = False) -> list[Folder]:
        found = []
        for path, (role, uid_next, validity, modseq) in sorted(self.folders.items()):
            flags = _SPECIAL_USE.get(role, ())
            known = None if role == "important" else role
            folder = Folder(path, "/", known, flags)  # type: ignore[arg-type]
            if with_status is not False and with_status(folder):
                self.asked.append(path)
                folder = replace(
                    folder, uid_next=uid_next, uid_validity=validity, highest_modseq=modseq
                )
            found.append(folder)
        return found

    def mailboxes(self, real: Mailboxes) -> Mailboxes:
        connections = SimpleNamespace(
            capabilities=lambda _account: SimpleNamespace(gmail=self.gmail), folders=self.listed
        )

        @contextmanager
        def lease(_user: int, _revision: object) -> Iterator[Any]:
            yield connections

        return SimpleNamespace(engine=real.engine, subkey=real.subkey, lease=lease)  # type: ignore[return-value]


def test_the_rule_sets_folders_off_the_index_are_checked_by_status(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    mailboxes: Mailboxes,
    user: User,
    account: int,
) -> None:
    lists = automatic(user_client, account, folder=["Lists"])
    read = automatic(user_client, account, IF_READ, folder=["Lists"])
    inbox = automatic(user_client, account)
    index_folder(db_session, user, account, "INBOX")
    db_session.commit()
    fake = StatusServer()
    fake.folders = {"INBOX": ("inbox", 9, VALIDITY, 1), "Lists": (None, 5, VALIDITY, 10)}
    status = fake.mailboxes(mailboxes)

    def check() -> None:
        check_rule_folders(db_session, status, user.id, account)

    # The first look wakes the folder's rule sets as mail arriving; INBOX is the sync's.
    check()
    assert fake.asked == ["Lists"]
    assert waiting(db_session) == sorted([(lists, account, 0), (read, account, 0)])
    [row] = db_session.scalars(select(RuleFolderStatus))
    assert (row.folder, row.uid_next, row.highest_modseq) == ("Lists", 5, 10)
    # The database's time, as the app's own changes have theirs.
    assert row.checked_at == db_session.scalar(text("SELECT now()"))
    clear(db_session)

    fake.folders["Lists"] = (None, 7, VALIDITY, 12)
    check()
    assert waiting(db_session) == sorted([(lists, account, 0), (read, account, 0)])
    clear(db_session)

    # Mail the user moved there since the last check, by its UID: the app's own, its
    # mod-sequence too. (The test's transaction has one time: the check goes back a minute.)
    db_session.execute(
        update(RuleFolderStatus).values(checked_at=text("now() - interval '1 minute'"))
    )
    moved = changes.organized(
        [item(account, "INBOX", 9, destination="Lists")],
        [_group(account, "Lists", 7)],
    )
    wake_after(sessions, user.id, moved)
    clear(db_session)
    fake.folders["Lists"] = (None, 8, VALIDITY, 13)
    check()
    assert (waiting(db_session), later(db_session)) == ([], [])

    # Another client's mail and mark at once: both are told.
    fake.folders["Lists"] = (None, 9, VALIDITY, 15)
    check()
    assert waiting(db_session) == sorted([(lists, account, 0), (read, account, 0)])
    clear(db_session)

    # A mod-sequence moved alone: some mark changed.
    fake.folders["Lists"] = (None, 9, VALIDITY, 16)
    check()
    assert (waiting(db_session), later(db_session)) == ([], [(read, account)])
    assert runs(db_session, inbox) == []


def _group(account: int, path: str, uid: int) -> Any:
    from mailroom_core.mail import GroupResult

    ref = format_ref(MessageRef(account, path, VALIDITY, uid))
    return GroupResult(account, "INBOX", count=1, destination=path, new_refs=(ref,))


def test_without_the_mail_client_every_rule_set_folder_is_checked(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    automatic(user_client, account)
    index_folder(db_session, user, account, "INBOX")
    db_session.commit()
    fake = StatusServer()
    fake.folders = {"INBOX": ("inbox", 9, VALIDITY, None), "Other": (None, 3, VALIDITY, None)}
    monkeypatch.setenv("MAILROOM_FEATURES", "filters")
    check_rule_folders(db_session, fake.mailboxes(mailboxes), user.id, account)
    assert fake.asked == ["INBOX"]


def test_without_condstore_a_fetch_inbox_s_watch_heard_is_some_mark(
    user_client: TestClient, db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    """STATUS gives no HIGHESTMODSEQ: only the watch on INBOX can tell a mark changed there."""
    inbox = automatic(user_client, account)
    read = automatic(user_client, account, IF_READ)
    listed = automatic(user_client, account, IF_READ, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"INBOX": ("inbox", 9, VALIDITY, None), "Lists": (None, 3, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    clear(db_session)
    # Nothing to tell a mark by on the timer, nor from a watch's reconnection.
    check_rule_folders(db_session, status, user.id, account)
    check_rule_folders(db_session, status, user.id, account, idle=True)
    assert later(db_session) == []
    check_rule_folders(db_session, status, user.id, account, idle=True, marked=True)
    assert (waiting(db_session), later(db_session)) == ([], [(read, account)])
    assert runs(db_session, inbox) == runs(db_session, listed) == []


@pytest.mark.parametrize("spam_and_trash", [False, True])
def test_on_gmail_the_labels_folders_are_all_mail_s_and_a_watch_syncs_it(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    spam_and_trash: bool,
) -> None:
    """All Mail known by its role, beside Spam's and Trash's rows, as when it is the only row."""
    automatic(user_client, account)
    automatic(user_client, account, folder=["Work"])
    automatic(user_client, account, folder=["[Gmail]", "Sent Mail"])
    role = "all" if spam_and_trash else None
    all_mail = index_folder(db_session, user, account, "[Gmail]/All Mail", role=role)
    if spam_and_trash:
        index_folder(db_session, user, account, "[Gmail]/Spam", role="junk")
        index_folder(db_session, user, account, "[Gmail]/Trash", role="trash", enabled=False)
    db_session.commit()
    fake = StatusServer(gmail=True)
    important = automatic(user_client, account, folder=["[Gmail]", "Important"])
    fake.folders = {
        "INBOX": ("inbox", 9, VALIDITY, 1),
        "Work": (None, 3, VALIDITY, 1),
        "[Gmail]/Sent Mail": ("sent", 4, VALIDITY, 1),
        "[Gmail]/Important": ("important", 5, VALIDITY, 1),
    }
    check_rule_folders(db_session, fake.mailboxes(mailboxes), user.id, account, idle=True)
    # Gmail's own labels have no folder the sync wakes: the check keeps them.
    assert fake.asked == ["[Gmail]/Important", "[Gmail]/Sent Mail"]
    assert (important, account, 0) in waiting(db_session)
    assert [job["folder_id"] for job in jobs(db_session, "sync_folder")] == [all_mail]


def test_a_rule_set_folder_no_longer_wanted_is_forgotten(
    user_client: TestClient, db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    made = automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    assert len(db_session.scalars(select(RuleFolderStatus)).all()) == 1
    assert user_client.delete(f"/api/v1/rule-sets/{made}").status_code in (200, 204)
    check_rule_folders(db_session, status, user.id, account)
    assert db_session.scalars(select(RuleFolderStatus)).all() == []
    assert rule_folders.rule_folders(db_session, user.id, account) == []


def test_a_rule_set_enabled_again_wakes_for_what_came_meanwhile(
    user_client: TestClient, db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    """Disabled to be edited, its folder's record goes: the first check after wakes it, joining
    the run that turning it on queued, which waits behind that check: one run, not two."""
    made = automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    clear(db_session)
    path = f"/api/v1/rule-sets/{made}"
    assert user_client.patch(path, json={"enabled": False}).status_code == 200
    check_rule_folders(db_session, status, user.id, account)
    assert db_session.scalars(select(RuleFolderStatus)).all() == []
    assert user_client.patch(path, json={"name": "Lists, again"}).status_code == 200
    fake.folders["Lists"] = (None, 7, VALIDITY, None)
    assert user_client.patch(path, json={"enabled": True}).status_code == 200
    check_rule_folders(db_session, status, user.id, account)
    assert waiting(db_session) == [(made, account, 0)]
    [run] = runs(db_session, made)
    assert (run.trigger, run.cause) == ("manual", "user")
    # Its run done, the next check finds nothing new: no second run.
    finish_jobs(db_session)
    db_session.execute(update(FilterRun).values(started_at=func.now(), finished_at=func.now()))
    check_rule_folders(db_session, status, user.id, account)
    assert len(runs(db_session, made)) == 1


def test_a_uidvalidity_changed_wakes_as_mail_arriving_and_rebases(
    user_client: TestClient, db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    made = automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 50, VALIDITY, 9)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    clear(db_session)
    fake.folders["Lists"] = (None, 3, VALIDITY + 1, 2)
    check_rule_folders(db_session, status, user.id, account)
    assert waiting(db_session) == [(made, account, 0)]
    db_session.expire_all()
    [row] = db_session.scalars(select(RuleFolderStatus))
    assert (row.uid_validity, row.uid_next, row.highest_modseq) == (VALIDITY + 1, 3, 2)


@pytest.mark.parametrize(
    "error",
    [MailError("unreachable"), PasswordMissing(), AccountNotFound()],
    ids=lambda error: type(error).__name__,
)
def test_a_check_the_account_refuses_is_left_for_the_next(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    caplog: pytest.LogCaptureFixture,
    error: Exception,
) -> None:
    automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    clear(db_session)
    [before] = db_session.execute(select(RuleFolderStatus.__table__)).all()

    def refused(*_args: object, **_kwargs: object) -> list[Folder]:
        raise error

    fake.listed = refused  # type: ignore[method-assign]
    check_rule_folders(db_session, fake.mailboxes(mailboxes), user.id, account)
    db_session.expire_all()
    assert db_session.execute(select(RuleFolderStatus.__table__)).all() == [before]
    assert (waiting(db_session), later(db_session)) == ([], [])
    [record] = [r for r in caplog.records if r.msg == "rule_folders_check_failed"]
    expected = error.code if isinstance(error, MailError) else type(error).__name__
    assert record.__dict__["error"] == expected


def test_a_burst_past_the_cap_is_told_apart_by_its_newest(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    told: list[list[int | None]] = []
    monkeypatch.setattr(
        rule_folders,
        "wake_found",
        lambda _db, _user, _account, _validity, found: told.append([s.uid for s in found]),
    )
    fake.folders["Lists"] = (None, 5 + rule_folders.MAX_ARRIVALS + 20, VALIDITY, None)
    check_rule_folders(db_session, status, user.id, account)
    [uids] = told
    assert uids == list(range(25, 5 + rule_folders.MAX_ARRIVALS + 20))


def test_a_wake_that_fails_in_a_check_keeps_what_it_read(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    automatic(user_client, account, folder=["Lists"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)

    def broken(*_args: object) -> None:
        msg = "the subject"
        raise RuntimeError(msg)

    monkeypatch.setattr(rule_folders, "wake_found", broken)
    fake.folders["Lists"] = (None, 8, VALIDITY, None)
    check_rule_folders(db_session, status, user.id, account)
    db_session.expire_all()
    [row] = db_session.scalars(select(RuleFolderStatus))
    assert row.uid_next == 8
    assert "rule_set_wake_failed" in caplog.text
    assert "the subject" not in caplog.text


def test_a_folder_whose_status_failed_keeps_its_record(
    user_client: TestClient, db_session: Session, mailboxes: Mailboxes, user: User, account: int
) -> None:
    automatic(user_client, account, folder=["Lists"])
    automatic(user_client, account, folder=["Other"])
    fake = StatusServer()
    fake.folders = {"Lists": (None, 5, VALIDITY, None), "Other": (None, 3, VALIDITY, None)}
    status = fake.mailboxes(mailboxes)
    check_rule_folders(db_session, status, user.id, account)
    clear(db_session)
    listed = fake.listed

    def lists_failing(account_id: int, *, with_status: Any = False) -> list[Folder]:
        return [
            replace(each, uid_next=None, uid_validity=None) if each.path == "Lists" else each
            for each in listed(account_id, with_status=with_status)
        ]

    fake.listed = lists_failing  # type: ignore[method-assign]
    fake.folders["Other"] = (None, 4, VALIDITY, None)
    check_rule_folders(db_session, fake.mailboxes(mailboxes), user.id, account)
    db_session.expire_all()
    kept = {row.folder: row.uid_next for row in db_session.scalars(select(RuleFolderStatus))}
    assert kept == {"Lists": 5, "Other": 4}


def test_on_gmail_a_snoozed_message_s_label_back_is_no_new_mail(
    user_client: TestClient, db_session: Session, user: User, account: int, server: FakeServer
) -> None:
    inbox = automatic(user_client, account)
    folder_id = index_folder(db_session, user, account, "[Gmail]/All Mail", uid_next=3)
    db_session.add(
        message(folder_id, user.id, 1, labels=["Snoozed"], gm_msgid=1, message_id="<s@x>")
    )
    db_session.add(message(folder_id, user.id, 2, labels=[], gm_msgid=2, message_id="<o@x>"))
    # The snooze's return, ledgered under its INBOX UID, which All Mail's does not share.
    db_session.add(
        TransferLedger(
            user_id=user.id,
            account_id=account,
            folder="INBOX",
            uid_validity=3,
            uid=40,
            message_id_hash=own.message_id_hash("<s@x>"),
        )
    )
    db_session.commit()
    server.uids = (1, 2)
    server.flags = dict.fromkeys((1, 2), frozenset())
    server.labels = {1: ("\\Inbox",), 2: ()}
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == []
    # Another message's \Inbox label, another client's, is mail arriving.
    server.labels = {1: ("\\Inbox",), 2: ("\\Inbox",)}
    run(db_session, server, user, account, folder_id)
    assert waiting(db_session) == [(inbox, account, 0)]


def test_the_detail_says_where_automatic_misses_the_marks_a_rule_set_reads(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    """Off the index and INBOX, marks are seen by HIGHESTMODSEQ only: not known, not seen."""

    def misses(made: int) -> bool:
        answer: bool = user_client.get(f"/api/v1/rule-sets/{made}").json()["automatic_misses_marks"]
        return answer

    read = automatic(user_client, account, IF_READ, folder=["Lists"])
    assert misses(read)
    assert misses(automatic(user_client, account, folder=["Lists"], marker="starred"))
    assert not misses(automatic(user_client, account, folder=["Lists"]))
    assert not misses(automatic(user_client, account, IF_READ))
    assert not misses(add_rule_set_for_all(user_client))
    # The index keeps its folder: the sync compares the rows' flags.
    lists = index_folder(db_session, user, account, "Lists")
    db_session.commit()
    assert not misses(read)
    db_session.execute(text(f"DELETE FROM app.mail_index_folder WHERE id = {lists}"))
    db_session.commit()
    assert misses(read)
    # A HIGHESTMODSEQ read of one of the account's folders: its server offers CONDSTORE.
    db_session.add(
        RuleFolderStatus(
            user_id=user.id,
            account_id=account,
            folder="Other",
            uid_validity=VALIDITY,
            uid_next=3,
            highest_modseq=9,
            checked_at=datetime.now(UTC),
        )
    )
    db_session.commit()
    assert not misses(read)


def add_rule_set_for_all(client: TestClient) -> int:
    return automatic(client, "all", IF_READ)
