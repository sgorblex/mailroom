"""Automatic rule sets woken by what the app itself does: what a call or a run changed, the wait of
a mark, and the chains of runs waking one another."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from mailroom.accounts.handled import store_handled_mark
from mailroom.filters import changes
from mailroom.filters.changes import (
    _LEAVING,
    _MARKING,
    _TAGGING,
    Changes,
    RunDone,
    names,
    wake_after,
    wake_in,
)
from mailroom.filters.own import OWN_CHANGE_TTL, message_id_hash, prune
from mailroom.filters.wake import ARRIVED, MARK_WAIT, MAX_DEPTH, Cause
from mailroom.models import FilterRun, OwnChange, RuleSet, TransferLedger
from mailroom.worker import tasks
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.runs import close_interrupted_runs, execute_run
from mailroom.worker.tasks import WAKE_RULE_SET, queue_woken_run, wake, wake_rule_sets
from mailroom_core.filters import Folder, Landed, Selected
from mailroom_core.mail import (
    AuditItem,
    GroupResult,
    MailError,
    MessageRef,
    Moved,
    format_ref,
    parse_handled,
)
from tests.test_api_filters import SHOP_SPEC, TO_ARCHIVE, add_filter
from tests.test_filter_runner import (
    add_account,
    add_rule_set,
    finish_jobs,
    queued_run,
    runs,
    set_run_filters,
)
from tests.test_mail_index_rows import message
from tests.test_mail_index_sync import jobs
from tests.test_mail_index_writes import folder as index_folder
from tests.test_wake import READ, leaf

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom.worker.context import Mailboxes

IF_READ = {"criterion": leaf("is_read"), "action": TO_ARCHIVE}
IF_HANDLED = {"criterion": leaf("is_handled"), "action": TO_ARCHIVE}


@pytest.fixture(autouse=True)
def _every_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MAILROOM_FEATURES", raising=False)


@pytest.fixture
def account(user_client: TestClient) -> int:
    return add_account(user_client)


def automatic(
    client: TestClient, account: int | str, spec: dict[str, Any] = SHOP_SPEC, **more: Any
) -> int:
    made = add_rule_set(client, account, **({"trigger": "automatic"} | more))
    add_filter(client, made, "F", spec)
    return made


def later(db: Session) -> list[tuple[int, int]]:
    return sorted((job["rule_set_id"], job["account_id"]) for job in jobs(db, WAKE_RULE_SET))


def waiting(db: Session) -> list[tuple[int, int, int]]:
    """The runs queued at once: their rule set, account and depth."""
    db.expire_all()
    rows = db.scalars(select(FilterRun).where(FilterRun.started_at.is_(None)))
    return sorted((run.rule_set_id, run.account_id, run.depth) for run in rows)


def item(account: int, folder: str, uid: int = 1, **more: Any) -> AuditItem:
    return AuditItem(account=account, folder=folder, uid=uid, **({"result": "ok"} | more))


def test_names_takes_any_delimiter_but_one_a_segment_holds() -> None:
    assert names("INBOX", ["INBOX"])
    assert names("INBOX/Shop", ["INBOX", "Shop"])
    assert names("INBOX.Shop", ["INBOX", "Shop"])
    assert names("A/B/C", ["A", "B", "C"])
    assert not names("A/B.C", ["A", "B", "C"])
    assert not names("A/B", ["A"])
    assert not names("A", ["A", "B"])
    assert not names("AB", ["A", "B"])
    assert not names("B/A", ["A", "B"])
    assert not names("A/B", ["A/B", "C"])
    assert names("A/B", ["A/B"])


def test_only_what_was_confirmed_is_a_change() -> None:
    copies = (format_ref(MessageRef(2, "X", 5, 9)),)
    groups = [
        GroupResult(
            1,
            "INBOX",
            count=2,
            destination="X",
            destination_account=2,
            trash="Trash",
            new_refs=copies,
        ),
        GroupResult(1, "Lists", error=MailError("timeout"), destination="X", trash="Bin"),
    ]
    found = changes.organized(
        [
            item(1, "inbox", 1, destination="Archive", message_id="<a@example.org>"),
            item(1, "INBOX", 2, destination="Failed", result="timeout"),
            item(1, "INBOX", 3, destination="Twice", result="server_error", copied=True),
            item(1, "All", 4, destination="Label", copied=True),
            item(1, "INBOX", 5, destination="X", destination_account=2, removed="trashed"),
            item(2, "X", 9, source_account=1, source_folder="INBOX"),
            item(1, "inbox", 6, seen=True, handled=False),
            item(1, "INBOX", 7, flagged=True, result="refused"),
        ],
        groups,
    )
    assert found.arrived.keys() == {(1, "Archive"), (1, "Label"), (2, "X"), (1, "Trash")}
    assert found.arrived[1, "Archive"].message_ids == {"<a@example.org>"}
    assert (found.arrived[2, "X"].count, found.arrived[2, "X"].uids) == (1, {9})
    assert (found.arrived[1, "Trash"].count, found.arrived[1, "Trash"].uids) == (2, set())
    [(key, marked)] = found.marked.items()
    assert key == (1, "INBOX")
    assert (marked.marked, marked.cleared, marked.uids) == ({"\\Seen"}, {"handled"}, {6})
    assert not changes.organized([], [])


def test_a_move_wakes_the_destinations_rule_sets_at_once_and_a_mark_later(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    """Without the mail index; thousands of messages wake each rule set once."""
    archived = automatic(user_client, account, folder=["Archive", "2026"])
    read = automatic(user_client, account, IF_READ)
    automatic(user_client, account)  # a mark it does not read
    items = [
        each
        for uid in range(3000)
        for each in (
            item(account, "INBOX", uid, destination="Archive/2026"),
            item(account, "INBOX", uid, seen=True),
        )
    ]
    wake_after(sessions, user.id, changes.organized(items, []))
    assert waiting(db_session) == [(archived, account, 0)]
    assert later(db_session) == [(read, account)]
    [job] = db_session.execute(
        text(
            f"SELECT lock, scheduled_at FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE task_name = :name"
        ),
        {"name": WAKE_RULE_SET},
    )
    # A lock held while it waits would hold back every later job of the mailbox.
    assert job.lock is None
    left = job.scheduled_at - datetime.now(UTC)
    assert MARK_WAIT - timedelta(seconds=8) < left <= MARK_WAIT


def test_nothing_is_woken_with_filters_or_run_filters_off(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    automatic(user_client, account)
    arrived = Changes()
    arrived.arrive(account, "INBOX")
    monkeypatch.setenv("MAILROOM_FEATURES", "mail")
    wake_after(sessions, user.id, arrived)
    monkeypatch.delenv("MAILROOM_FEATURES")
    wake_after(sessions, user.id + 1, arrived)
    set_run_filters(user_client, account, on=False)
    wake_after(sessions, user.id, arrived)
    assert waiting(db_session) == []


def test_a_call_concerning_no_rule_set_asks_the_database_once(
    user_client: TestClient, db_session: Session, user: User, account: int, count_queries: Any
) -> None:
    found = changes.organized([item(account, "INBOX", seen=True)], [])
    with count_queries() as queries:
        wake_in(db_session, user.id, found)
    assert len(queries) == 1


@pytest.fixture
def count_queries(db_session: Session) -> Any:
    from contextlib import contextmanager

    from sqlalchemy import event

    @contextmanager
    def counted() -> Any:
        seen: list[str] = []

        def note(_c: object, _cur: object, statement: str, *_rest: object) -> None:
            seen.append(statement)

        bind = db_session.connection()
        event.listen(bind, "before_cursor_execute", note)
        try:
            yield seen
        finally:
            event.remove(bind, "before_cursor_execute", note)

    return counted


def test_a_wake_that_fails_is_logged_by_its_type_only(
    user: User, caplog: pytest.LogCaptureFixture
) -> None:
    def broken() -> Any:
        raise OperationalError("select", {}, Exception("the subject: secret"))

    arrived = Changes()
    arrived.arrive(1, "INBOX")
    wake_after(broken, user.id, arrived)  # type: ignore[arg-type]
    [record] = [r for r in caplog.records if r.msg == "rule_set_wake_failed"]
    assert record.__dict__["error"] == "OperationalError"
    assert "secret" not in caplog.text


def test_a_mark_on_all_mail_reaches_the_folders_of_its_labels(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    all_mail = index_folder(db_session, user, account, "[Gmail]/All Mail")
    db_session.add(message(all_mail, user.id, 1, gm_msgid=41, labels=["\\Inbox", "Work/Now"]))
    db_session.add(message(all_mail, user.id, 2, gm_msgid=42, labels=["Other"]))
    db_session.commit()
    inbox = automatic(user_client, account, IF_READ)
    label = automatic(user_client, account, IF_READ, folder=["Work", "Now"])
    whole = automatic(user_client, account, IF_READ, folder=["[Gmail]", "All Mail"])
    automatic(user_client, account, IF_READ, folder=["Other"])
    seen = [item(account, "[Gmail]/All Mail", 1, seen=True)]
    wake_after(sessions, user.id, changes.organized(seen, []))
    assert later(db_session) == [(inbox, account), (label, account), (whole, account)]


def test_a_mark_on_another_gmail_folder_reaches_every_label_s_folder(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    """INBOX's UIDs are not All Mail's: the message may carry any label. Off Gmail, where the
    index has INBOX's row, a mark stays in its folder."""
    index_folder(db_session, user, account, "[Gmail]/All Mail")
    db_session.commit()
    inbox = automatic(user_client, account, IF_READ)
    label = automatic(user_client, account, IF_READ, folder=["Work"])
    whole = automatic(user_client, account, IF_READ, folder=["[Gmail]", "All Mail"])
    automatic(user_client, account, folder=["Other"])  # a mark it does not read
    seen = [item(account, "INBOX", 7, seen=True)]
    wake_after(sessions, user.id, changes.organized(seen, []))
    assert later(db_session) == [(inbox, account), (label, account), (whole, account)]
    finish_jobs(db_session)

    home = add_account(user_client, "home")
    index_folder(db_session, user, home, "INBOX")
    index_folder(db_session, user, home, "Work")
    db_session.commit()
    mine = automatic(user_client, home, IF_READ)
    automatic(user_client, home, IF_READ, folder=["Work"])
    wake_after(sessions, user.id, changes.organized([item(home, "INBOX", 7, seen=True)], []))
    assert later(db_session) == [(mine, home)]


def test_marking_handled_as_a_label_is_arriving_in_its_folder(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    store_handled_mark(db_session, user.id, account, parse_handled("label:Done"))
    db_session.commit()
    done = automatic(user_client, account, folder=["Done"])
    marked = automatic(user_client, account, IF_HANDLED)
    handled = changes.organized([item(account, "INBOX", handled=True)], [])
    wake_after(sessions, user.id, handled)
    assert waiting(db_session) == [(done, account, 0)]
    assert later(db_session) == [(marked, account)]
    finish_jobs(db_session)
    wake_after(sessions, user.id, changes.organized([item(account, "INBOX", handled=False)], []))
    assert later(db_session) == []


def test_a_further_mark_keeps_the_wait_and_mail_arriving_ends_it(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    made = automatic(user_client, account, IF_READ)

    def scheduled() -> list[datetime]:
        query = f"SELECT scheduled_at FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        return list(db_session.scalars(text(f"{query} WHERE task_name = '{WAKE_RULE_SET}'")))

    assert wake_rule_sets(db_session, user.id, account, ["INBOX"], READ) == []
    [first] = scheduled()
    wake_rule_sets(db_session, user.id, account, ["INBOX"], READ)
    assert scheduled() == [first]

    [run_id] = wake_rule_sets(db_session, user.id, account, ["INBOX"], ARRIVED)
    assert scheduled() == []
    # The run that waits reads a mark set meanwhile.
    assert wake_rule_sets(db_session, user.id, account, ["INBOX"], READ) == []
    assert wake_rule_sets(db_session, user.id, account, ["INBOX"], ARRIVED) == []
    assert scheduled() == []
    assert [run.id for run in runs(db_session, made)] == [run_id]


def test_a_mark_s_wait_the_worker_has_ended_leaves_mail_arriving_its_run(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    made = automatic(user_client, account, IF_READ)
    wake_rule_sets(db_session, user.id, account, ["INBOX"], READ)
    path = db_session.execute(text("SELECT current_setting('search_path')")).scalar_one()
    db_session.execute(text(f"SET LOCAL search_path = {PROCRASTINATE_SCHEMA}, {path}"))
    db_session.execute(text("UPDATE procrastinate_jobs SET status = 'doing'"))
    db_session.execute(text(f"SET LOCAL search_path = {path}"))
    [run_id] = wake_rule_sets(db_session, user.id, account, ["INBOX"], ARRIVED)
    assert queue_woken_run(db_session, made, account, woken_by=None, depth=0) is None
    assert [run.id for run in runs(db_session, made)] == [run_id]


def test_the_mark_s_run_is_queued_once_it_waited_if_the_rule_set_still_runs(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    made = automatic(user_client, account, IF_READ)
    run_id = queue_woken_run(db_session, made, account, woken_by=None, depth=0)
    [run] = runs(db_session, made)
    assert (run.id, run.trigger, run.cause) == (run_id, "automatic", "mark")
    assert (run.woken_by, run.depth) == (None, 0)
    finish_jobs(db_session)
    set_run_filters(user_client, account, on=False)
    assert queue_woken_run(db_session, made, account, woken_by=None, depth=0) is None
    set_run_filters(user_client, account, on=True)
    user_client.post(f"/api/v1/rule-sets/{made}/disable")
    assert queue_woken_run(db_session, made + 1, account, woken_by=None, depth=0) is None


def test_a_chain_keeps_the_deepest_place_asked_of_a_run(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    waker = automatic(user_client, add_account(user_client, "home"))
    made = automatic(user_client, account, IF_READ)
    run_id = queued_run(user_client, waker)
    by = Cause(run_id, waker, 2)
    # A mark of the user's, then one of a run's, then mail arriving.
    wake_rule_sets(db_session, user.id, account, ["INBOX"], READ)
    woken = db_session.get_one(RuleSet, made)
    wake(db_session, woken, account, arrived=False, by=by)
    [job] = jobs(db_session, WAKE_RULE_SET)
    assert (job["woken_by"], job["depth"]) == (run_id, 3)
    wake_rule_sets(db_session, user.id, account, ["INBOX"], ARRIVED)
    [run] = runs(db_session, made)
    assert (run.woken_by, run.depth, run.cause) == (run_id, 3, "rule_set")
    # One the IDLE watch queued first takes the chain's place.
    db_session.delete(run)
    finish_jobs(db_session)
    wake_rule_sets(db_session, user.id, account, ["INBOX"], ARRIVED)
    assert runs(db_session, made)[0].cause == "arrival"
    wake(db_session, woken, account, arrived=True, by=by)
    db_session.expire_all()
    [run] = runs(db_session, made)
    assert (run.woken_by, run.depth, run.cause) == (run_id, 3, "rule_set")
    # Gone with the run that woke it.
    db_session.delete(db_session.get_one(FilterRun, run_id))
    db_session.flush()
    db_session.expire_all()
    assert runs(db_session, made)[0].woken_by is None


def test_a_run_now_a_run_joins_keeps_its_cause(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    waker = automatic(user_client, add_account(user_client, "home"))
    made = automatic(user_client, account)
    run_id = queued_run(user_client, waker)
    mine = queued_run(user_client, made)
    wake(
        db_session,
        db_session.get_one(RuleSet, made),
        account,
        arrived=True,
        by=Cause(run_id, waker, 0),
    )
    db_session.expire_all()
    [run] = runs(db_session, made)
    assert (run.id, run.cause, run.woken_by, run.depth) == (mine, "user", run_id, 1)


def test_the_runs_list_names_the_rule_set_whose_run_woke_one(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    waker = automatic(user_client, add_account(user_client, "home"))
    name = user_client.get(f"/api/v1/rule-sets/{waker}").json()["name"]
    made = automatic(user_client, account)
    run_id = queued_run(user_client, waker)
    wake(
        db_session,
        db_session.get_one(RuleSet, made),
        account,
        arrived=True,
        by=Cause(run_id, waker, 0),
    )
    db_session.commit()
    [listed] = user_client.get(f"/api/v1/rule-sets/{made}/runs").json()
    assert (listed["trigger"], listed["cause"], listed["depth"]) == ("automatic", "rule_set", 1)
    assert (listed["woken_by_rule_set"], listed["chain_stopped"]) == (
        {"id": waker, "name": name},
        False,
    )
    # Not once that run is gone.
    db_session.delete(db_session.get_one(FilterRun, run_id))
    db_session.commit()
    [listed] = user_client.get(f"/api/v1/rule-sets/{made}/runs").json()
    assert (listed["cause"], listed["woken_by_rule_set"]) == ("rule_set", None)


def acting(
    account: int,
    moved: dict[tuple[int, str], Landed] | None = None,
    *,
    executed: bool = True,
    error: Exception | None = None,
    during: Callable[[], None] = lambda: None,
) -> Callable[..., None]:
    """A ``Folder.run_into`` whose filters each matched a message, moved to ``moved``."""

    def run_into(
        _self: object, report: Any, filters: list[Any], *_a: object, **kwargs: Any
    ) -> None:
        kwargs["changed"].add((account, "INBOX"))
        for each in filters:
            report["filters"].append(
                {
                    "spec": None,
                    "action": str(each.action),
                    "matched": [{"uid": 1, "from": None, "subject": None, "date": None}],
                    "executed": executed,
                }
            )
        kwargs["changed"].update(moved or {})
        kwargs["moved"].update(moved or {})
        during()
        if error is not None:
            raise error

    return run_into


@pytest.mark.parametrize("error", [None, MailError("timeout"), RuntimeError("x")], ids=repr)
def test_a_run_wakes_others_by_what_it_did_however_it_ended(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception | None,
) -> None:
    home = add_account(user_client, "home")
    mark = {"criterion": leaf("is_unread"), "action": leaf("mark_as_read")}
    own = automatic(user_client, account, mark)
    read = automatic(user_client, account, IF_READ)
    automatic(user_client, account, SHOP_SPEC)
    archive = automatic(user_client, account, folder=["Archive"])
    copies = automatic(user_client, home, folder=["Shop"])
    # A rule set whose own criterion its own action makes match.
    add_filter(user_client, own, "Own", IF_READ)
    run_id = queued_run(user_client, own)
    moved = {(account, "Archive"): Landed(1), (home, "Shop"): Landed(1)}
    monkeypatch.setattr(Folder, "run_into", acting(account, moved, error=error))
    db_session.execute(text("UPDATE app.filter_run SET depth = 1"))
    db_session.commit()
    db_session.expire_all()
    execute_run(db_session, run_id, mailboxes)
    assert waiting(db_session) == [(archive, account, 2), (copies, home, 2)]
    assert later(db_session) == [(read, account)]
    assert [(run.woken_by, run.cause) for run in runs(db_session, archive)] == [
        (run_id, "rule_set")
    ]
    assert (runs(db_session, own)[0].error is None) == (error is None)


def test_a_run_wakes_nothing_by_a_filter_that_did_not_finish(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mark = {"criterion": leaf("is_unread"), "action": leaf("mark_as_read")}
    own = automatic(user_client, account, mark)
    automatic(user_client, account, IF_READ)
    monkeypatch.setattr(Folder, "run_into", acting(account, executed=False))
    execute_run(db_session, queued_run(user_client, own), mailboxes)
    assert (waiting(db_session), later(db_session)) == ([], [])


def test_a_run_refused_wakes_nothing_and_one_removed_still_wakes(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own = automatic(user_client, account)
    archive = automatic(user_client, account, folder=["Archive"])
    run_id = queued_run(user_client, own)

    def remove() -> None:
        assert user_client.delete(f"/api/v1/rule-sets/{own}").status_code in (200, 204)

    moved = {(account, "Archive"): Landed(1)}
    monkeypatch.setattr(Folder, "run_into", acting(account, moved, during=remove))
    set_run_filters(user_client, account, on=False)
    execute_run(db_session, run_id, mailboxes)
    set_run_filters(user_client, account, on=True)
    assert waiting(db_session) == []
    finish_jobs(db_session)
    execute_run(db_session, queued_run(user_client, own), mailboxes)
    assert waiting(db_session) == [(archive, account, 1)]
    assert [run.woken_by for run in runs(db_session, archive)] == [None]


def test_a_chain_stops_at_the_cap_and_keeps_what_it_did_as_its_own(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    user: User,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A run an IDLE watch queued meanwhile joins the chain; what the run did is kept with its
    depth, for the sync, and no message is put out of the rule sets' reach."""
    own = automatic(user_client, account)
    back = automatic(user_client, account, folder=["Archive"])
    run_id = queued_run(user_client, own)
    run = db_session.get_one(FilterRun, run_id)
    run.depth = MAX_DEPTH
    db_session.commit()
    [idle] = wake_rule_sets(db_session, user.id, account, ["Archive"], ARRIVED)
    refs = [format_ref(MessageRef(account, "Archive", 7, 12))]
    monkeypatch.setattr(
        Folder,
        "run_into",
        acting(account, {(account, "Archive"): Landed(1, refs), (account, "Other"): Landed(1)}),
    )
    execute_run(db_session, run_id, mailboxes)
    assert waiting(db_session) == [(back, account, MAX_DEPTH)]
    assert [each.id for each in runs(db_session, back)] == [idle]
    assert runs(db_session, own)[0].chain_stopped
    assert not runs(db_session, back)[0].chain_stopped
    assert db_session.scalars(select(TransferLedger)).all() == []
    kept = {row.folder: row for row in db_session.scalars(select(OwnChange))}
    assert kept.keys() == {"Archive", "Other", "INBOX"}
    archive = kept["Archive"]
    assert (kept["INBOX"].left, kept["INBOX"].arrivals, archive.left) == (True, 0, False)
    assert (archive.run_id, archive.rule_set_id, archive.depth) == (run_id, own, MAX_DEPTH)
    assert (archive.uid_validity, archive.uids, archive.arrivals) == (7, [12], 1)
    [record] = [r for r in caplog.records if r.msg == "run_chain_stopped"]
    assert (record.__dict__["run_id"], record.__dict__["depth"]) == (run_id, MAX_DEPTH)


def test_a_run_counts_what_landed_in_each_folder_without_copyuid(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    """Each folder's arrivals are what moved there, never all the run took out of its folder."""
    home = add_account(user_client, "home")
    automatic(user_client, account, folder=["Archive"])
    automatic(user_client, home, folder=["Shop"])
    leaving = [TO_ARCHIVE, leaf("trash"), {"type": "move_to_account", "args": {}}]
    done = RunDone(
        "none",
        leaving,
        report={"filters": [{"executed": True, "matched": [{"uid": 1}] * 3}] * 3},
    )
    on = Selected(SimpleNamespace(account=account), "/", done.changed, done.moved)  # type: ignore[arg-type]
    on.landed(Moved("Archive", None), 2)
    on.landed(Moved("Lists", None), 1)
    # What a move to another account notes: its copies, and the originals in Trash.
    done.moved[home, "Shop"] = Landed(3)
    done.moved[account, "Trash"] = Landed(3)
    wake_after(sessions, user.id, done.changes(account, ["INBOX"]))
    db_session.expire_all()
    kept = {
        (row.account_id, row.folder): row.arrivals for row in db_session.scalars(select(OwnChange))
    }
    assert kept == {
        (account, "Archive"): 2,
        (account, "Lists"): 1,
        (account, "Trash"): 3,
        (home, "Shop"): 3,
    }


def test_a_wake_that_fails_leaves_the_run_as_it_went(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    account: int,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    own = automatic(user_client, account)
    automatic(user_client, account, folder=["Archive"])

    def broken(*_args: object, **_kwargs: object) -> None:
        msg = "a secret"
        raise RuntimeError(msg)

    run_id = queued_run(user_client, own)
    monkeypatch.setattr(tasks, "queue_run", broken)
    monkeypatch.setattr(Folder, "run_into", acting(account, {(account, "Archive"): Landed(1)}))
    execute_run(db_session, run_id, mailboxes)
    [run] = runs(db_session, own)
    assert (run.error, run.finished_at is not None) == (None, True)
    assert "rule_set_wake_failed" in caplog.text
    assert "a secret" not in caplog.text


def test_the_marks_an_action_leaves() -> None:
    def left(action: dict[str, Any], marker: str = "none") -> dict[str, bool]:
        done = RunDone(
            marker,
            [action],
            changed={(1, "INBOX")},
            report={"filters": [{"executed": True, "matched": [{"uid": 4}]}]},
        )
        found = done.changes(1, ["INBOX"]).marked
        marked = found.get((1, "INBOX"))
        if marked is None:
            return {}
        assert marked.uids == {4}
        return dict.fromkeys(marked.marked, True) | dict.fromkeys(marked.cleared, False)

    star_and_read = {"seq": [leaf("star"), {"seq": [leaf("mark_as_read")]}]}
    assert left(star_and_read) == {"\\Flagged": True, "\\Seen": True}
    assert left(leaf("no_op")) == {}
    assert left(leaf("no_op"), "handled") == {"handled": False}
    assert left(leaf("star"), "starred") == {"\\Flagged": True}
    assert left({"seq": [leaf("mark_as_read"), TO_ARCHIVE]}, "starred") == {}
    assert left(leaf("delete")) == {}


def test_every_action_of_the_engine_is_known() -> None:
    from mailroom_core.filters import json_schema

    leaves = json_schema()["$defs"]["action_leaf"]["oneOf"]
    every = {name for each in leaves for name in each["properties"]["type"]["enum"]}
    assert every == {*_MARKING, *_LEAVING, *_TAGGING, "no_op"}


def test_a_wait_is_no_interrupted_run(
    user_client: TestClient, db_session: Session, user: User, account: int
) -> None:
    automatic(user_client, account, IF_READ)
    wake_rule_sets(db_session, user.id, account, ["INBOX"], READ)
    assert close_interrupted_runs(db_session) == []
    assert len(jobs(db_session, WAKE_RULE_SET)) == 1


def test_a_send_is_an_arrival_in_sent_and_marks_what_it_answers() -> None:
    answered = MessageRef(1, "INBOX", 7, 3)
    found = changes.sent(1, "Sent", answered)
    assert found.arrived.keys() == {(1, "Sent")}
    assert found.marked[1, "INBOX"].marked == {"\\Answered"}
    assert not changes.sent(1, None, None)


def test_what_the_app_did_is_kept_as_its_own_by_ids_only(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    account: int,
) -> None:
    store_handled_mark(db_session, user.id, account, parse_handled("keyword:Done"))
    db_session.commit()
    nothing = changes.organized([item(account, "INBOX", seen=True)], [])
    wake_after(sessions, user.id, nothing)
    # No automatic rule set on the account: nothing to tell apart later.
    assert db_session.scalars(select(OwnChange)).all() == []

    automatic(user_client, account, folder=["Archive"])
    done = changes.organized(
        [
            item(account, "INBOX", 3, destination="Archive", message_id="<m@example.org>"),
            item(account, "INBOX", 4, seen=True, handled=True),
        ],
        [],
    )
    wake_after(sessions, user.id, done)
    wake_after(sessions, user.id, changes.marked_read(account, "Lists"))
    db_session.expire_all()
    kept = {row.folder: row for row in db_session.scalars(select(OwnChange))}
    archive, inbox, lists = kept["Archive"], kept["INBOX"], kept["Lists"]
    assert (archive.run_id, archive.rule_set_id, archive.depth) == (None, None, None)
    assert (archive.arrivals, archive.uids) == (1, [])
    assert archive.message_ids == [message_id_hash("<m@example.org>")]
    assert (inbox.marked, inbox.cleared, inbox.marked_uids) == (["\\seen", "done"], [], [4])
    assert (lists.marked, lists.marked_uids) == (["\\seen"], None)
    assert abs(archive.expires_at - archive.created_at - OWN_CHANGE_TTL) < timedelta(seconds=5)
    assert "m@example.org" not in repr(
        db_session.execute(text("SELECT * FROM app.own_change")).all()
    )

    later = archive.expires_at + timedelta(seconds=1)
    assert prune(db_session, archive.created_at) == 0
    assert prune(db_session, later) == 3
    db_session.commit()
    assert db_session.scalars(select(OwnChange)).all() == []


def test_switching_an_enabled_rule_set_to_automatic_runs_it_once(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    """It wakes for what changes from now on: the mail already there is run on at once."""
    made = automatic(user_client, account, trigger="scheduled", interval_minutes=30)
    path = f"/api/v1/rule-sets/{made}"
    assert user_client.patch(path, json={"trigger": "automatic"}).status_code == 200
    [run] = runs(db_session, made)
    assert (run.trigger, run.cause, run.started_at) == ("manual", "user", None)
    finish_jobs(db_session)
    assert user_client.patch(path, json={"name": "Again"}).status_code == 200
    assert len(runs(db_session, made)) == 1
    # Not while disabled, nor from another trigger than to Automatic.
    assert user_client.patch(path, json={"trigger": "manual"}).status_code == 200
    assert user_client.patch(path, json={"enabled": False}).status_code == 200
    assert user_client.patch(path, json={"trigger": "automatic"}).status_code == 200
    assert len(runs(db_session, made)) == 1


def test_turning_an_automatic_rule_set_on_runs_it_once(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    """Mail that came while it was off would otherwise wait for the next change."""
    made = automatic(user_client, account, enabled=False)
    path = f"/api/v1/rule-sets/{made}"
    assert user_client.patch(path, json={"enabled": True}).status_code == 200
    [run] = runs(db_session, made)
    assert (run.trigger, run.cause, run.account_id, run.started_at) == (
        "manual",
        "user",
        account,
        None,
    )
    # The folder check goes first: its first look joins the run instead of queuing another.
    order = db_session.execute(
        text(
            f"SELECT task_name FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
            " WHERE status = 'todo' ORDER BY priority DESC, id"
        )
    ).scalars()
    assert list(order) == [tasks.CHECK_RULE_FOLDERS, tasks.RUN_RULE_SET]
    finish_jobs(db_session)
    # Already on, or turned on as another trigger: nothing.
    assert user_client.patch(path, json={"enabled": True}).status_code == 200
    assert user_client.patch(path, json={"enabled": False}).status_code == 200
    assert user_client.patch(path, json={"trigger": "manual"}).status_code == 200
    assert user_client.patch(path, json={"enabled": True}).status_code == 200
    assert len(runs(db_session, made)) == 1


def test_a_scheduled_rule_set_turned_on_is_not_run_at_once(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    made = automatic(user_client, account, trigger="scheduled", interval_minutes=30, enabled=False)
    assert user_client.patch(f"/api/v1/rule-sets/{made}", json={"enabled": True}).status_code == 200
    assert runs(db_session, made) == []


def test_turned_on_and_switched_at_once_it_runs_once(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    made = automatic(user_client, account, trigger="manual", enabled=False)
    path = f"/api/v1/rule-sets/{made}"
    changed = user_client.patch(path, json={"enabled": True, "trigger": "automatic"})
    assert changed.status_code == 200
    [run] = runs(db_session, made)
    assert (run.trigger, run.cause) == ("manual", "user")
    assert len(jobs(db_session, tasks.RUN_RULE_SET)) == 1


def test_an_all_accounts_rule_set_turned_on_runs_on_each_running_account(
    user_client: TestClient, db_session: Session, account: int
) -> None:
    home = add_account(user_client, "home")
    add_account(user_client, "off", run_filters=False)
    made = automatic(user_client, "all", enabled=False)
    assert user_client.patch(f"/api/v1/rule-sets/{made}", json={"enabled": True}).status_code == 200
    assert sorted(run.account_id for run in runs(db_session, made)) == sorted([account, home])
    assert {run.cause for run in runs(db_session, made)} == {"user"}
