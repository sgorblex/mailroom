"""Tests for rule specs: to_spec(), spec loaders, schema, derived eq/repr."""

import json
from datetime import UTC, date, datetime
from typing import Any, cast
from unittest.mock import MagicMock, patch

import jsonschema
import pytest

import mailroom_core.filters as filters_module
from mailroom_core.filters.actions.action import Action
from mailroom_core.filters.actions.delete import Delete
from mailroom_core.filters.actions.flags import (
    MarkAsAnswered,
    MarkAsRead,
    MarkAsUnanswered,
    MarkAsUnread,
    MarkHandled,
    MarkToSort,
    Star,
    UnmarkHandled,
    UnmarkToSort,
    Unstar,
)
from mailroom_core.filters.actions.move import Junk, MoveTo, Trash
from mailroom_core.filters.actions.noop import NoOp
from mailroom_core.filters.actions.tags import AddTag, RemoveTag
from mailroom_core.filters.actions.transfer import AccountTarget, MoveToAccount
from mailroom_core.filters.criteria.address import (
    BccContains,
    BccIs,
    BccMatches,
    CcContains,
    CcIs,
    CcMatches,
    FromContains,
    FromDomain,
    FromIs,
    FromIsAny,
    FromMatches,
    FromMatchesName,
    ToContains,
    ToIs,
    ToMatches,
)
from mailroom_core.filters.criteria.body import BodyContains, BodyMatches
from mailroom_core.filters.criteria.criterion import Anything, Criterion
from mailroom_core.filters.criteria.date import OlderThan, OlderThanAge, OlderThanDays
from mailroom_core.filters.criteria.flags import (
    HasFlag,
    IsAnswered,
    IsHandled,
    IsNotHandled,
    IsNotToSort,
    IsRead,
    IsStarred,
    IsToSort,
    IsUnanswered,
    IsUnread,
    IsUnstarred,
    LacksFlag,
)
from mailroom_core.filters.criteria.lists import ListIs
from mailroom_core.filters.criteria.subject import SubjectContains, SubjectIs, SubjectMatches
from mailroom_core.filters.criteria.tags import HasTag, LacksTag
from mailroom_core.filters.criteria.thread import InThread, ThreadMembers
from mailroom_core.filters.filter import Filter, If
from mailroom_core.filters.flags import Flag
from mailroom_core.filters.message import Message
from mailroom_core.filters.path import Path
from mailroom_core.filters.selected import Selected
from mailroom_core.filters.spec import (
    NotSerializableError,
    SpecError,
    json_schema,
    load_action,
    load_criterion,
    load_filter,
)
from mailroom_core.mail import MailboxContext, ParsedMessage
from mailroom_core.render import Address

CRITERIA: list[Criterion] = [
    Anything(),
    BccContains("list@"),
    BccIs("me@example.com"),
    BccMatches(r".*@example\.com"),
    BodyContains("unsubscribe"),
    BodyMatches(r"order #\d+"),
    CcContains("team"),
    CcIs("boss@example.com"),
    CcMatches(r"boss@.*"),
    FromContains("noreply"),
    FromDomain("example.com"),
    FromDomain("bücher.de", incl_subdomains=True),
    FromIs("news@example.com"),
    FromIsAny(["a@example.com", "b@example.org"]),
    FromMatches(r".*@example\.(com|org)"),
    FromMatchesName(r"Example .*"),
    HasFlag(Flag.FLAGGED),
    HasFlag(Flag.TO_SORT),
    HasTag("work"),
    InThread("muted-1"),
    IsAnswered(),
    IsHandled(),
    IsNotHandled(),
    IsNotToSort(),
    IsRead(),
    IsStarred(),
    IsToSort(),
    IsUnanswered(),
    IsUnread(),
    IsUnstarred(),
    LacksFlag(Flag.SEEN),
    LacksTag("$MailroomTag-ab12cd34"),
    ListIs("news.example.com"),
    OlderThan(date(2025, 1, 31)),
    OlderThanDays(30),
    OlderThanAge(10, "minutes"),
    OlderThanAge(2, "hours"),
    SubjectContains("Invoice"),
    SubjectIs("Weekly digest"),
    SubjectMatches(r"\[Preview\] .*"),
    ToContains("members@"),
    ToContains("members@", incl_cc=True, incl_bcc=True),
    ToIs("me@example.com"),
    ToIs("me@example.com", incl_cc=True),
    ToMatches(r"me\+.*@example\.com"),
    ToMatches(r"me\+.*@example\.com", incl_bcc=True),
]

ACTIONS: list[Action] = [
    AddTag("next_trip"),
    Delete(),
    Junk(),
    MarkAsAnswered(),
    MarkAsRead(),
    MarkAsUnanswered(),
    MarkAsUnread(),
    MarkHandled(),
    MarkToSort(),
    MoveTo(Path(["Archive", "2025"])),
    MoveTo(Path("INBOX")),
    MoveToAccount(2, Path(["Archive", "2025"])),
    NoOp(),
    RemoveTag("work"),
    Star(),
    Trash(),
    Trash(Path(["Deleted Items"])),
    UnmarkHandled(),
    UnmarkToSort(),
    Unstar(),
]

COMBINED_CRITERIA: list[Criterion] = [
    FromIs("a@example.com") & SubjectContains("x"),
    FromIs("a@example.com") | ToIs("b@example.com") | CcIs("c@example.com"),
    ~IsRead(),
    ~(FromIs("a@example.com") & IsUnread()),
    (FromIs("a@example.com") | FromIs("b@example.com")) & ~SubjectMatches(r"\[Preview\] .*"),
    BodyMatches("x") & OlderThan("01-Jan-2025") & HasFlag(Flag.ANSWERED),
    OlderThanDays(7) & ~IsStarred(),
]

COMBINED_ACTIONS: list[Action] = [
    MarkAsRead() + MoveTo(Path("Archive")),
    Star() + MoveToAccount(3, Path("INBOX")),
    MarkAsRead().then(Star()).then(Trash()),
]


def _msg(**fields: Any) -> Message:
    """A message whose parsed fields are `fields`: addresses as (name, address) pairs, a naive
    date taken as UTC."""
    flags = fields.pop("flags", [])

    def people(key: str) -> tuple[Address, ...]:
        return tuple(
            Address(name or None, address or None) for name, address in fields.get(key, [])
        )

    sent = fields.get("date")
    parsed = ParsedMessage(
        sender=people("from_"),
        to=people("to"),
        cc=people("cc"),
        bcc=people("bcc"),
        subject=fields.get("subject", ""),
        date=sent.replace(tzinfo=UTC) if sent is not None else None,
        text=fields.get("text", ""),
        list_id=fields.get("list_id"),
    )
    return Message(0, parsed, flags)


MESSAGES = [
    _msg(),
    _msg(
        from_=[("Example News", "news@example.com")],
        to=[("", "me@example.com")],
        subject="Weekly digest",
        list_id="News.Example.com",
        text="order #12 unsubscribe",
        date=datetime(2024, 5, 1),  # noqa: DTZ001
        flags=[b"\\Seen", b"\\Answered"],
    ),
    _msg(
        from_=[("", "a@example.com")],
        cc=[("", "boss@example.com")],
        bcc=[("", "me+x@example.com")],
        subject="[Preview] Invoice",
        date=datetime(2026, 1, 1),  # noqa: DTZ001
        flags=[b"\\Flagged"],
    ),
]


def _same_criterion(a: Criterion, b: Criterion) -> None:
    assert type(a) is type(b)
    assert a == b
    assert a.to_spec() == b.to_spec()
    assert a.imap_query.criteria() == b.imap_query.criteria()
    assert a.is_efficient == b.is_efficient
    assert [a.func(m) for m in MESSAGES] == [b.func(m) for m in MESSAGES]


def _validator(definition: str) -> jsonschema.protocols.Validator:
    schema = json_schema()
    sub = {"$schema": schema["$schema"], "$defs": schema["$defs"], "$ref": f"#/$defs/{definition}"}
    cls = jsonschema.validators.validator_for(schema)
    cls.check_schema(schema)
    return cls(sub, format_checker=cls.FORMAT_CHECKER)


def _json_round_trip(spec: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = json.loads(json.dumps(spec))
    return result


def _exported(base: type) -> set[type]:
    return {
        obj
        for name in filters_module.__all__
        if isinstance(obj := getattr(filters_module, name), type)
        and issubclass(obj, base)
        and obj is not base
    }


def _selected() -> Selected:
    """A Selected on a MagicMock client whose LIST answers Archive and Archive.2025."""
    client = MagicMock()
    client.list_folders.return_value = [((), b".", "Archive"), ((), b".", "Archive.2025")]
    context = MailboxContext(client, "INBOX", False, 1, 1, None, "a")
    return Selected(context, ".")


class TestCoverage:
    def test_every_exported_criterion_is_covered(self) -> None:
        assert {type(c) for c in CRITERIA} == _exported(Criterion)

    def test_every_exported_action_is_covered(self) -> None:
        assert {type(a) for a in ACTIONS} == _exported(Action)

    def test_schema_lists_exactly_the_registered_types(self) -> None:
        defs = json_schema()["$defs"]
        for definition, base in (("criterion_leaf", Criterion), ("action_leaf", Action)):
            in_schema = {
                name
                for variant in defs[definition]["oneOf"]
                for name in variant["properties"]["type"]["enum"]
            }
            exported = {cast("Any", cls).spec_type for cls in _exported(base)}
            assert in_schema == exported


class TestCriterionRoundTrip:
    @pytest.mark.parametrize("criterion", CRITERIA + COMBINED_CRITERIA, ids=repr)
    def test_round_trip(self, criterion: Criterion) -> None:
        loaded = load_criterion(_json_round_trip(criterion.to_spec()))
        _same_criterion(criterion, loaded)

    @pytest.mark.parametrize("criterion", CRITERIA + COMBINED_CRITERIA, ids=repr)
    def test_spec_validates_against_schema(self, criterion: Criterion) -> None:
        _validator("criterion").validate(criterion.to_spec())


class TestActionRoundTrip:
    @pytest.mark.parametrize("action", ACTIONS + COMBINED_ACTIONS, ids=repr)
    def test_round_trip(self, action: Action) -> None:
        loaded = load_action(_json_round_trip(action.to_spec()))
        assert type(loaded) is type(action)
        assert loaded == action
        assert loaded.name == action.name

    @pytest.mark.parametrize("action", ACTIONS + COMBINED_ACTIONS, ids=repr)
    def test_spec_validates_against_schema(self, action: Action) -> None:
        _validator("action").validate(action.to_spec())

    def test_move_to_executes_same_move(self) -> None:
        on_a, on_b = _selected(), _selected()
        action = MarkAsRead() + MoveTo(Path(["Archive", "2025"]))
        with patch("mailroom_core.filters.actions.move.move_uids") as move:
            action.execute(on_a, [1])
            load_action(action.to_spec()).execute(on_b, [1])
        assert [c.args[1:] for c in move.call_args_list] == [([1], "Archive.2025")] * 2
        for on in (on_a, on_b):
            on.context.client.add_flags.assert_called_once_with([1], [b"\\Seen"], silent=True)


class TestFilterRoundTrip:
    def test_round_trip_and_schema(self) -> None:
        f = If(FromIs("list@example.edu") & SubjectMatches(r"Digest, Vol \d+")).then(
            MarkAsRead() + MoveTo(Path(["Lists", "Nerds"]))
        )
        spec = f.to_spec()
        assert spec == {
            "criterion": {
                "and": [
                    {"type": "from_is", "args": {"addr": "list@example.edu"}},
                    {"type": "subject_matches", "args": {"pattern": r"Digest, Vol \d+"}},
                ]
            },
            "action": {
                "seq": [
                    {"type": "mark_as_read"},
                    {"type": "move_to", "args": {"folder": ["Lists", "Nerds"]}},
                ]
            },
        }
        jsonschema.validate(spec, json_schema())
        loaded = load_filter(_json_round_trip(spec))
        assert loaded == f
        _same_criterion(loaded.criterion, f.criterion)
        assert loaded.action.name == f.action.name


class TestSpecFormat:
    def test_leaf_without_args_omits_args(self) -> None:
        assert IsRead().to_spec() == {"type": "is_read"}

    def test_defaults_are_recorded(self) -> None:
        assert ToContains("a").to_spec() == {
            "type": "to_contains",
            "args": {"addr": "a", "incl_cc": False, "incl_bcc": False},
        }
        assert Trash().to_spec() == {"type": "trash", "args": {"folder": None}}

    def test_subclass_records_its_own_type(self) -> None:
        assert IsRead().to_spec() != HasFlag(Flag.SEEN).to_spec()
        assert HasFlag(Flag.SEEN).to_spec() == {"type": "has_flag", "args": {"flag": "SEEN"}}

    @pytest.mark.parametrize("cutoff", [date(2025, 1, 1), datetime(2025, 1, 1, 12), "01-Jan-2025"])  # noqa: DTZ001
    def test_dates_normalise_to_iso(self, cutoff: date | datetime | str) -> None:
        assert OlderThan(cutoff).to_spec() == {
            "type": "older_than",
            "args": {"cutoff_date": "2025-01-01"},
        }

    def test_chains_flatten(self) -> None:
        a, b, c = FromIs("a"), FromIs("b"), FromIs("c")
        assert (a & b & c).to_spec() == {"and": [a.to_spec(), b.to_spec(), c.to_spec()]}
        assert (a & (b & c)) == (a & b & c)
        assert ((a | b) & c).to_spec() == {"and": [{"or": [a.to_spec(), b.to_spec()]}, c.to_spec()]}
        assert (NoOp() + (Star() + Unstar())).to_spec() == {
            "seq": [{"type": "no_op"}, {"type": "star"}, {"type": "unstar"}]
        }

    def test_to_spec_returns_a_copy(self) -> None:
        c = MoveTo(Path(["A"]))
        c.to_spec()["args"]["folder"].append("B")
        assert c.to_spec() == {"type": "move_to", "args": {"folder": ["A"]}}

    def test_schema_is_shipped(self) -> None:
        assert json_schema()["$defs"]["filter"]["required"] == ["criterion", "action"]


class TestHostArguments:
    MEMBERS = ThreadMembers(frozenset({"<a@x.org>"}))

    def test_the_thread_members_are_not_in_the_spec(self) -> None:
        criterion = InThread("t1", threads=lambda _: self.MEMBERS)
        assert criterion.to_spec() == {"type": "in_thread", "args": {"thread": "t1"}}
        assert criterion == InThread("t1")

    def test_the_loader_supplies_them(self) -> None:
        asked: list[str] = []

        def threads(name: str) -> ThreadMembers:
            asked.append(name)
            return self.MEMBERS

        spec = {
            "criterion": {"and": [{"not": {"type": "in_thread", "args": {"thread": "t1"}}}]},
            "action": {"type": "mark_as_read"},
        }
        loaded = load_filter(spec, threads=threads)
        member = Message(0, ParsedMessage((), (), (), (), "", None, "", message_id="<a@x.org>"), [])
        assert asked == ["t1"]
        assert loaded.criterion.func(member) is False
        assert load_filter(spec).criterion.func(member) is True

    def test_a_spec_cannot_carry_them(self) -> None:
        with pytest.raises(SpecError, match="threads"):
            load_criterion({"type": "in_thread", "args": {"thread": "t1", "threads": "x"}})

    def test_the_account_resolver_is_not_in_the_spec(self) -> None:
        action = MoveToAccount(2, Path("X"), accounts=lambda _: AccountTarget(MagicMock(), 1))
        assert action.to_spec() == {
            "type": "move_to_account",
            "args": {"account": 2, "folder": ["X"]},
        }
        assert action == MoveToAccount(2, Path("X"))

    def test_the_loader_supplies_the_account_resolver_inside_a_sequence(self) -> None:
        def accounts(account: int) -> AccountTarget:
            return AccountTarget(MagicMock(), account)

        spec = {
            "criterion": {"type": "is_read"},
            "action": {
                "seq": [
                    {"type": "star"},
                    {"type": "move_to_account", "args": {"account": 2, "folder": ["X"]}},
                ]
            },
        }
        on = _selected()
        load_filter(spec, accounts=accounts).action.execute(on, [1])
        assert on.left == {1}
        [finish] = on.deferred
        with patch("mailroom_core.filters.actions.transfer.move_to_account") as move:
            finish()
        assert move.call_args.kwargs["max_bytes"] == 2

    def test_a_spec_cannot_carry_the_account_resolver(self) -> None:
        with pytest.raises(SpecError, match="accounts"):
            load_action(
                {
                    "type": "move_to_account",
                    "args": {"account": 2, "folder": ["X"], "accounts": "x"},
                }
            )

    @pytest.mark.parametrize(
        "after",
        [
            {"type": "delete"},
            {"type": "trash"},
            {"type": "junk"},
            {"type": "move_to", "args": {"folder": ["Y"]}},
            {"type": "move_to_account", "args": {"account": 3, "folder": ["Y"]}},
            {"seq": [{"type": "star"}, {"type": "trash"}]},
        ],
    )
    def test_nothing_moves_or_deletes_after_it_in_a_sequence(self, after: dict[str, Any]) -> None:
        move = {"type": "move_to_account", "args": {"account": 2, "folder": ["X"]}}
        with pytest.raises(SpecError, match="after move_to_account"):
            load_action({"seq": [move, {"type": "mark_as_read"}, after]})
        with pytest.raises(SpecError, match="after move_to_account"):
            load_action({"seq": [{"seq": [move]}, after]})
        # Flags after it, and a move or a delete before it, are fine.
        if "move_to_account" not in str(after):
            load_action({"seq": [after, move, {"type": "star"}]})

    @pytest.mark.parametrize("account", [0, -1, "2", True, 1.5])
    def test_the_account_is_a_positive_integer(self, account: object) -> None:
        with pytest.raises(SpecError):
            load_action({"type": "move_to_account", "args": {"account": account, "folder": ["X"]}})


class TestEqualityAndRepr:
    def test_equal_specs_are_equal_and_hash_equal(self) -> None:
        assert FromIs("a") == FromIs("a")
        assert hash(FromIs("a")) == hash(FromIs("a"))
        assert FromIs("a") != FromIs("b")
        assert FromIs("a") != FromContains("a")
        assert ToIs("a") == ToIs("a", incl_cc=False)
        assert MoveTo(Path("X")) == MoveTo(Path(["X"]))
        assert len({IsRead(), IsRead(), IsUnread()}) == 2
        loose = ToIs("a", incl_cc=cast("Any", 1))
        assert (loose == ToIs("a", incl_cc=True)) == (hash(loose) == hash(ToIs("a", incl_cc=True)))

    def test_criterion_never_equals_action(self) -> None:
        assert Anything() != NoOp()

    def test_custom_objects_compare_by_identity(self) -> None:
        custom = Criterion(lambda _: True)
        assert custom == custom
        assert custom != Criterion(lambda _: True)
        assert (custom & IsRead()) != (custom & IsRead())

    def test_filter_equality(self) -> None:
        assert Filter(IsRead(), Star()) == If(IsRead()).then(Star())
        assert Filter(IsRead(), Star()) != Filter(IsRead(), Unstar())
        assert hash(Filter(IsRead(), Star())) == hash(Filter(IsRead(), Star()))

    def test_repr(self) -> None:
        crit = (FromIs("a@b") | ToContains("x", incl_cc=True)) & ~IsRead()
        assert repr(crit) == (
            "((FromIs(addr='a@b') | ToContains(addr='x', incl_cc=True, incl_bcc=False))"
            " & ~IsRead())"
        )
        action = MarkAsRead() + MoveTo(Path(["A", "B"]))
        assert repr(action) == "(MarkAsRead() + MoveTo(folder=['A', 'B']))"
        assert str(action) == "mark as read; move to A/B"
        assert repr(Filter(IsRead(), Star())) == "Filter(IsRead(), Star())"

    def test_custom_repr_falls_back(self) -> None:
        assert repr(Criterion(lambda _: True)).startswith("<mailroom_core.filters.")


class TestNotSerializable:
    def test_custom_criterion(self) -> None:
        with pytest.raises(NotSerializableError):
            Criterion(lambda _: True).to_spec()

    def test_custom_action(self) -> None:
        with pytest.raises(NotSerializableError):
            Action(lambda conn, msgids, *, delimiter: None, name="custom").to_spec()

    def test_combinations_with_custom_parts(self) -> None:
        custom = Criterion(lambda _: True)
        for crit in (custom & IsRead(), IsRead() | custom, ~custom):
            with pytest.raises(NotSerializableError):
                crit.to_spec()
        with pytest.raises(NotSerializableError):
            (Star() + Action(lambda conn, msgids, *, delimiter: None)).to_spec()
        with pytest.raises(NotSerializableError):
            Filter(custom, Star()).to_spec()

    def test_subclass_without_own_spec_type(self) -> None:
        class MyFrom(FromIs):
            def __init__(self) -> None:
                super().__init__("me@example.com")

        with pytest.raises(NotSerializableError):
            MyFrom().to_spec()

    def test_argument_without_json_form(self) -> None:
        with pytest.raises(NotSerializableError):
            SubjectIs(cast("Any", b"bytes")).to_spec()

    def test_is_a_type_error(self) -> None:
        assert issubclass(NotSerializableError, TypeError)


class TestLoadErrors:
    @pytest.mark.parametrize(
        "spec",
        [
            {"type": "nope"},
            {"type": "move_to", "args": {"folder": ["A"]}},
            {"type": "from_is"},
            {"type": "from_is", "args": {"address": "a"}},
            {"type": "from_is", "args": {"addr": ["a"]}},
            {"type": "from_is", "args": {"addr": "a"}, "extra": 1},
            {"type": "has_flag", "args": {"flag": "DELETED"}},
            {"type": "older_than", "args": {"cutoff_date": "31/01/2025"}},
            {"type": "older_than_days", "args": {"days": -1}},
            {"type": "older_than_days", "args": {"days": 36501}},
            {"type": "older_than_days", "args": {"days": "7"}},
            {"type": "older_than_age", "args": {"amount": 0, "unit": "minutes"}},
            {"type": "older_than_age", "args": {"amount": 100001, "unit": "hours"}},
            {"type": "older_than_age", "args": {"amount": 5, "unit": "days"}},
            {"type": "older_than_age", "args": {"amount": 5}},
            {"type": "from_is_any", "args": {"addrs": []}},
            {"type": "from_is_any", "args": {"addrs": [""]}},
            {"type": "from_is_any", "args": {"addrs": "a@example.com"}},
            {"and": []},
            {"and": [{"type": "is_read"}], "or": [{"type": "is_read"}]},
            {"seq": [{"type": "star"}]},
            {},
        ],
        ids=json.dumps,
    )
    def test_bad_criterion_spec(self, spec: dict[str, Any]) -> None:
        with pytest.raises(SpecError):
            load_criterion(spec)
        with pytest.raises(jsonschema.ValidationError):
            _validator("criterion").validate(spec)

    def test_bad_action_spec(self) -> None:
        with pytest.raises(SpecError):
            load_action({"type": "is_read"})
        with pytest.raises(SpecError):
            load_action({"type": "move_to", "args": {"folder": "A/B"}})

    def test_bad_filter_spec(self) -> None:
        with pytest.raises(SpecError):
            load_filter({"criterion": {"type": "is_read"}})
        with pytest.raises(SpecError):
            load_filter(cast("Any", []))

    def test_spec_error_is_a_value_error(self) -> None:
        assert issubclass(SpecError, ValueError)
