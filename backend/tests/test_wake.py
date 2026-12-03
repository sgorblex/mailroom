"""What wakes automatic rule sets: the criteria and markers a mark concerns, and the runs
``wake_rule_sets`` queues."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from mailroom.accounts.handled import store_handled_mark
from mailroom.filters.mute import MUTE_SPEC
from mailroom.filters.wake import _READS, ARRIVED, FolderChange, Marks, concerns
from mailroom.models import FilterRun, RuleSet
from mailroom.worker.tasks import WAKE_RULE_SET, wake_rule_sets
from mailroom_core.filters import json_schema
from mailroom_core.mail import HandledMark, parse_handled
from tests.test_api_filters import FROM_SHOP, SHOP_SPEC, TO_ARCHIVE, add_filter, rule_set
from tests.test_filter_runner import add_account, add_rule_set, run_out
from tests.test_mail_index_sync import jobs
from tests.test_mute import mute_rule_set

if TYPE_CHECKING:
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import User

STAR = parse_handled("star")
KEYWORD = parse_handled("keyword:$MailroomHandled")
SORT = parse_handled("keyword:$MailroomSort")
LABEL = parse_handled("label:Done")


def marks(*names: str, handled: bool = False) -> Marks:
    labels = frozenset(name[6:] for name in names if name.startswith("label:"))
    flags = frozenset(name for name in names if not name.startswith("label:"))
    return Marks(flags=flags, labels=labels, handled=handled)


def marked(*names: str, handled: bool = False) -> FolderChange:
    return FolderChange(marked=marks(*names, handled=handled))


def cleared(*names: str, handled: bool = False) -> FolderChange:
    return FolderChange(cleared=marks(*names, handled=handled))


HANDLED = marked(handled=True)
NOT_HANDLED = cleared(handled=True)
READ, UNREAD = marked("\\Seen"), cleared("\\Seen")
STARRED, UNSTARRED = marked("\\Flagged"), cleared("\\Flagged")
EVERY_MARK = ("\\Seen", "\\Flagged", "\\Answered", "$MailroomSort", "Other", "label:Done")


def leaf(name: str, **args: object) -> dict[str, Any]:
    return {"type": name, "args": args} if args else {"type": name}


def concerned(
    change: FolderChange,
    *criteria: dict[str, Any],
    marker: str = "none",
    kind: str = "user",
    handled: HandledMark = STAR,
) -> bool:
    row = RuleSet(marker=marker, kind=kind)
    specs = [{"criterion": criterion, "action": TO_ARCHIVE} for criterion in criteria]
    return concerns(change, row, specs, handled)


def test_every_criterion_on_a_mark_is_known() -> None:
    """A criterion added to the engine must say here which mark it reads, if any."""
    leaves = json_schema()["$defs"]["criterion_leaf"]["oneOf"]
    names = {name for each in leaves for name in each["properties"]["type"]["enum"]}
    assert {name for name in names if name.startswith("is_")} == set(_READS)
    assert {
        name
        for each in leaves
        if "flag" in str(each["properties"].get("args", {}))
        for name in each["properties"]["type"]["enum"]
    } == {"has_flag", "lacks_flag"}


@pytest.mark.parametrize(
    ("flag", "present", "absent"),
    [
        ("\\Seen", leaf("is_read"), leaf("is_unread")),
        ("\\Flagged", leaf("is_starred"), leaf("is_unstarred")),
        ("\\Answered", leaf("is_answered"), leaf("is_unanswered")),
        ("$MailroomSort", leaf("is_to_sort"), leaf("is_not_to_sort")),
        ("\\SEEN", leaf("has_flag", flag="SEEN"), leaf("lacks_flag", flag="SEEN")),
        ("$mailroomsort", leaf("has_flag", flag="TO_SORT"), leaf("lacks_flag", flag="TO_SORT")),
    ],
)
def test_a_mark_concerns_the_criteria_it_can_make_match(
    flag: str, present: dict[str, Any], absent: dict[str, Any]
) -> None:
    assert concerned(marked(flag), present, handled=LABEL)
    assert concerned(cleared(flag), absent, handled=LABEL)
    # The change that can only end a match.
    assert not concerned(marked(flag), absent, handled=LABEL)
    assert not concerned(cleared(flag), present, handled=LABEL)
    # Another mark.
    others = [name for name in EVERY_MARK if name.lower() != flag.lower()]
    assert not concerned(FolderChange(marked=marks(*others)), present, handled=LABEL)
    assert not concerned(FolderChange(cleared=marks(*others)), absent, handled=LABEL)


def test_negations_and_combinations() -> None:
    read, unread = leaf("is_read"), leaf("is_unread")
    assert concerned(UNREAD, {"not": read})
    assert not concerned(READ, {"not": read})
    assert concerned(READ, {"not": unread})
    assert concerned(READ, {"not": {"not": read}})
    assert not concerned(UNREAD, {"not": {"not": read}})
    nested = {"and": [FROM_SHOP, {"not": {"or": [leaf("is_starred"), unread]}}]}
    assert concerned(READ, nested)
    assert concerned(UNSTARRED, nested)
    assert not concerned(STARRED, nested)
    assert not concerned(UNREAD, nested)
    assert concerned(READ, FROM_SHOP, read)  # the second filter


@pytest.mark.parametrize("marker", ["none", "starred", "handled"])
@pytest.mark.parametrize("handled", [STAR, KEYWORD, LABEL])
def test_marks_no_criterion_or_marker_reads_concern_nothing(
    marker: str, handled: HandledMark
) -> None:
    others = [FROM_SHOP, leaf("anything"), leaf("older_than_days", days=3), leaf("made_up")]
    for change in (READ, UNREAD, marked("\\Answered"), marked("$MailroomSort", "label:Other")):
        assert not concerned(change, *others, marker=marker, handled=handled)
    assert not concerned(FolderChange(), *others, leaf("is_read"), marker=marker, handled=handled)
    if marker == "none":
        for names in EVERY_MARK:
            assert not concerned(marked(names, handled=True), *others, handled=handled)


@pytest.mark.parametrize(
    ("handled", "kept", "others"),
    [
        (STAR, "\\Flagged", ["$MailroomHandled", "label:Done"]),
        (KEYWORD, "$mailroomhandled", ["\\Flagged", "label:$MailroomHandled", "$MailroomSort"]),
        (SORT, "$MailroomSort", ["\\Flagged", "$MailroomHandled"]),
        (LABEL, "label:Done", ["\\Flagged", "Done", "label:done", "label:Other"]),
    ],
)
def test_handled_is_what_the_account_keeps_it_as(
    handled: HandledMark, kept: str, others: list[str]
) -> None:
    has, lacks = leaf("is_handled"), leaf("is_not_handled")
    for change in (HANDLED, marked(kept)):
        assert concerned(change, has, handled=handled)
        assert concerned(change, FROM_SHOP, marker="handled", handled=handled)
        assert not concerned(change, lacks, handled=handled)
    for change in (NOT_HANDLED, cleared(kept)):
        assert concerned(change, lacks, handled=handled)
        assert not concerned(change, has, handled=handled)
        assert not concerned(change, FROM_SHOP, marker="handled", handled=handled)
    assert not concerned(marked(*others), has, handled=handled)
    assert not concerned(cleared(*others), lacks, handled=handled)
    assert not concerned(marked(*others), FROM_SHOP, marker="handled", handled=handled)


def test_marking_handled_is_also_the_flag_it_is_kept_as() -> None:
    star, sort = leaf("is_starred"), leaf("is_to_sort")
    assert concerned(HANDLED, star, handled=STAR)
    assert concerned(HANDLED, FROM_SHOP, marker="starred", handled=STAR)
    assert concerned(HANDLED, sort, handled=SORT)
    for handled in (KEYWORD, SORT, LABEL):
        assert not concerned(HANDLED, star, handled=handled)
        assert not concerned(HANDLED, FROM_SHOP, marker="starred", handled=handled)
    for handled in (STAR, KEYWORD, LABEL):
        assert not concerned(HANDLED, sort, handled=handled)


def test_a_marked_only_rule_set() -> None:
    assert concerned(STARRED, FROM_SHOP, marker="starred")
    assert not concerned(UNSTARRED, FROM_SHOP, marker="starred")
    # Marked before, a criterion's own mark completes the match.
    assert concerned(READ, leaf("is_read"), marker="starred")
    # With nothing to run, no mark wakes it.
    assert not concerned(STARRED, marker="starred")


def test_mail_arriving_concerns_every_rule_set() -> None:
    assert concerned(ARRIVED)
    assert concerned(ARRIVED, FROM_SHOP, marker="handled", handled=LABEL)
    assert concerned(ARRIVED, MUTE_SPEC["criterion"], kind="mute")
    assert concerned(FolderChange(arrived=True, marked=marks("\\Seen")), FROM_SHOP)


def test_no_mark_concerns_a_mute_rule_set() -> None:
    for names in EVERY_MARK:
        for change in (marked(names, handled=True), cleared(names, handled=True)):
            assert not concerned(change, MUTE_SPEC["criterion"], kind="mute")


def wake(db: Session, user: User, account: int, change: FolderChange, *folder: str) -> list[int]:
    """The rule sets woken, in order: at once for mail arriving, later for marks. Their runs are
    then rolled back."""
    savepoint = db.begin_nested()
    woken = wake_rule_sets(db, user.id, account, folder or ("INBOX",), change)
    found = [db.get_one(FilterRun, run_id) for run_id in woken]
    assert all((run.trigger, run.account_id) == ("automatic", account) for run in found)
    rule_sets = [run.rule_set_id for run in found]
    if not change.arrived:
        assert rule_sets == []
        later = jobs(db, WAKE_RULE_SET)
        assert all(job["account_id"] == account for job in later)
        rule_sets = [job["rule_set_id"] for job in later]
    savepoint.rollback()
    return rule_sets


IF_HANDLED = {"criterion": leaf("is_handled"), "action": TO_ARCHIVE}
IF_READ = {"criterion": leaf("is_read"), "action": TO_ARCHIVE}


def test_a_mark_wakes_only_the_runnable_rule_sets_it_concerns(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = add_account(user_client)
    home = add_account(user_client, "home", run_filters=False)

    def add(account: int | str = work, spec: dict[str, Any] = IF_HANDLED, **changes: Any) -> int:
        made = add_rule_set(user_client, account, **({"trigger": "automatic"} | changes))
        add_filter(user_client, made, "F", spec)
        return made

    plain = add(spec=SHOP_SPEC)
    reads = add(spec=IF_READ)
    handled = add()
    only = add(spec=SHOP_SPEC, marker="starred")
    everywhere = add("all")
    archived = add(folder=["Archive"])
    add(enabled=False)
    add(trigger="manual")
    add(trigger="scheduled", interval_minutes=5)
    add(home)
    off = add(spec=SHOP_SPEC)
    disabled = add_filter(user_client, off, "Off", IF_HANDLED)
    user_client.patch(f"/api/v1/filters/{disabled}", json={"enabled": False})
    muting = mute_rule_set(db_session, user, work).id

    arrived = [plain, reads, handled, only, everywhere, off, muting]
    assert wake(db_session, user, work, ARRIVED) == arrived
    assert wake(db_session, user, work, READ) == [reads]
    assert wake(db_session, user, work, UNREAD) == []
    assert wake(db_session, user, work, HANDLED) == [handled, only, everywhere]
    assert wake(db_session, user, work, NOT_HANDLED) == []
    assert wake(db_session, user, work, HANDLED, "Archive") == [archived]
    assert wake(db_session, user, work, HANDLED, "Elsewhere") == []
    assert wake(db_session, user, work, FolderChange()) == []
    # An account whose Run filters is off, and another user's rule sets.
    assert wake(db_session, user, home, HANDLED) == []
    assert wake_rule_sets(db_session, user.id + 1, work, ["INBOX"], HANDLED) == []


def test_an_all_accounts_rule_set_follows_each_accounts_own_handled(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    star, keyword, label = (add_account(user_client, name) for name in ("star", "key", "label"))
    store_handled_mark(db_session, user.id, keyword, KEYWORD)
    store_handled_mark(db_session, user.id, label, LABEL)
    db_session.commit()
    made = add_rule_set(user_client, "all", trigger="automatic", marker="handled")
    add_filter(user_client, made, "Shop", SHOP_SPEC)

    kept = {star: "\\Flagged", keyword: "$MailroomHandled", label: "label:Done"}
    for account, own in kept.items():
        for mark in kept.values():
            woken = wake(db_session, user, account, marked(mark))
            assert woken == ([made] if mark == own else [])
        assert wake(db_session, user, account, HANDLED) == [made]
        assert wake(db_session, user, account, NOT_HANDLED) == []


def test_the_former_trigger_is_taken_and_past_runs_keep_it(
    user_client: TestClient, db_session: Session
) -> None:
    """``new_mail`` is taken for ``automatic``, which is what is kept and answered; a run that
    recorded it is listed as it did."""
    work = add_account(user_client)
    path = f"/api/v1/accounts/{work}/rule-sets"
    made = user_client.post(path, json=rule_set(trigger="new_mail")).json()
    assert made["trigger"] == "automatic"
    one = f"/api/v1/rule-sets/{made['id']}"
    assert user_client.patch(one, json={"trigger": "manual"}).json()["trigger"] == "manual"
    assert user_client.patch(one, json={"trigger": "new_mail"}).json()["trigger"] == "automatic"
    refused = rule_set(trigger="new_mail", interval_minutes=5)
    assert user_client.post(path, json=refused).status_code == 400
    assert user_client.post(path, json=rule_set(trigger="mark")).status_code == 422
    stored = db_session.get_one(RuleSet, made["id"])
    assert (stored.trigger, stored.enabled) == ("automatic", False)

    past = FilterRun(rule_set_id=stored.id, account_id=work, trigger="new_mail", dry_run=False)
    db_session.add(past)
    db_session.commit()
    assert run_out(user_client, stored.id, past.id)["trigger"] == "new_mail"
