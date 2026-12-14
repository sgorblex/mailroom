"""The suggestions of one user, computed from their triage signals and their mail index
(``docs/requirements/filters.md``, *Suggestions*): plain counts, no model.

Signals of the last ``WINDOW`` are grouped by account, folder acted from, what was done (with a
move's destination) and key: the List-Id, the sender, the sender's domain. A group is proposed
with ``MIN_MESSAGES`` messages on ``MIN_DAYS`` days, at ``MIN_CONSISTENCY`` or more: its messages
over those plus the ones that disagree (its signals taken back, the key's messages of the folder
treated otherwise, and the key's mail of the folder still there, or still unmarked, a day after
it came). The narrowest key wins; a filter of the folder already naming the key, and a key the
user dismissed, leave it out. Senders of one folder and action are merged into one
``from_is_any``, or into a filter that already does that action on such a list. Beside them, the
suggestions about the filters themselves (``health``).
"""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from sqlalchemy import any_, delete, func, literal, or_, select, text

from mailroom.accounts.handled import handled_marks
from mailroom.errors import Refusal
from mailroom.filters.changes import names
from mailroom.filters.providers import public_provider
from mailroom.filters.service import checked_spec
from mailroom.mail.index import NOTIFY_CHANNEL
from mailroom.mail.index.reads import is_handled
from mailroom.models import (
    Filter,
    FilterSuggestion,
    MailIndexFolder,
    MailIndexMessage,
    RuleSet,
    SuggestionDismissal,
    TriageSignal,
)
from mailroom.suggestions import health
from mailroom_core.mail import STAR

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from sqlalchemy import ColumnElement
    from sqlalchemy.orm import Session

WINDOW: Final = timedelta(days=30)
MIN_MESSAGES: Final = 3
MIN_DAYS: Final = 2
MIN_CONSISTENCY: Final = 0.8
SETTLE: Final = timedelta(days=1)
"""How long mail of a key may wait in its folder before it counts as left alone."""
MAX_OPEN: Final = 20
MAX_EVIDENCE: Final = 20
PLACEMENT: Final = frozenset({"move", "trash", "junk"})
"""Actions that take a message out of its folder: they disagree with one another."""

type KeyKind = Literal["list", "from", "domain"]
_ORDER: Final[dict[str, int]] = {"list": 0, "from": 1, "domain": 2}


@dataclass(frozen=True, slots=True, order=True)
class Key:
    kind: KeyKind
    value: str

    def out(self) -> dict[str, str]:
        return {"kind": self.kind, "value": self.value}


@dataclass(frozen=True, slots=True)
class _Place:
    account_id: int
    folder: str
    action: str
    destination: str | None


@dataclass(slots=True)
class _Group:
    place: _Place
    key: Key
    agree: dict[str, TriageSignal] = field(default_factory=dict)
    """Each message (its Message-ID, else its signal's id) the action was done to."""
    undone: set[str] = field(default_factory=set)
    other: set[str] = field(default_factory=set)
    """The key's messages of the folder treated otherwise."""
    left: int = 0
    """The key's mail of the folder left alone."""
    now: int = 0
    """The key's mail of the folder a filter would act on now."""

    @property
    def disagree(self) -> int:
        return len(self.undone) + len(self.other) + self.left

    @property
    def senders(self) -> set[str]:
        return {signal.sender for signal in self.agree.values()}

    @property
    def supported(self) -> bool:
        """Done often enough, on enough days, to qualify if it is consistent too."""
        days = {signal.at.astimezone(UTC).date() for signal in self.agree.values()}
        return len(self.agree) >= MIN_MESSAGES and len(days) >= MIN_DAYS

    def qualifies(self) -> bool:
        agree = len(self.agree)
        return self.supported and agree / (agree + self.disagree) >= MIN_CONSISTENCY


@dataclass(slots=True)
class Proposal:
    """A suggestion as computed, before it is kept (``refresh``)."""

    account_id: int | None
    """None: about a filter of a rule set for all accounts."""
    folder: str
    kind: Literal["new", "extend", "disable", "review"]
    keys: list[Key]
    action: str
    destination: str | None
    spec: dict[str, Any] | None
    agree: int
    disagree: int
    evidence: list[dict[str, Any]]
    matching_now: int
    first_at: datetime | None
    last_at: datetime | None
    filter_id: int | None = None

    @property
    def fingerprint(self) -> str:
        parts = [
            self.account_id,
            self.folder,
            self.kind,
            self.action,
            self.destination,
            [key.out() for key in sorted(self.keys)],
            self.filter_id,
        ]
        return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def _message(signal: TriageSignal) -> str:
    return signal.message_id or f"#{signal.id}"


def _keys(signal: TriageSignal) -> list[Key]:
    keys: list[Key] = []
    if signal.list_id:
        keys.append(Key("list", signal.list_id))
    keys.append(Key("from", signal.sender))
    if not public_provider(signal.domain):
        keys.append(Key("domain", signal.domain))
    return keys


def _category(action: str) -> str:
    return "placement" if action in PLACEMENT else action


def _groups(signals: Iterable[TriageSignal]) -> list[_Group]:
    groups: dict[tuple[_Place, Key], _Group] = {}
    done: dict[tuple[int, str, str, Key], dict[str, _Place]] = defaultdict(dict)
    for signal in signals:
        place = _Place(signal.account_id, signal.folder, signal.action, signal.destination)
        message = _message(signal)
        for key in _keys(signal):
            group = groups.setdefault((place, key), _Group(place, key))
            if signal.undone:
                group.undone.add(message)
            else:
                group.agree[message] = signal
                where = (signal.account_id, signal.folder, _category(signal.action), key)
                done[where][message] = place
    for group in groups.values():
        place = group.place
        where = (place.account_id, place.folder, _category(place.action), group.key)
        group.other = {m for m, place in done[where].items() if place != group.place}
    return list(groups.values())


def _key_matches(key: Key) -> ColumnElement[bool]:
    address = func.lower(MailIndexMessage.sender[0]["address"].astext)
    if key.kind == "list":
        return func.lower(MailIndexMessage.list_id) == key.value
    if key.kind == "from":
        return address == key.value
    return func.split_part(address, "@", 2) == key.value


def _count_index(db: Session, user_id: int, groups: Sequence[_Group], now: datetime) -> None:
    """Each group's mail left alone and mail a filter would act on now, from the mail index."""
    folders: dict[tuple[int, str], int] = {
        (account_id, path): folder_id
        for folder_id, account_id, path in db.execute(
            select(MailIndexFolder.id, MailIndexFolder.account_id, MailIndexFolder.path).where(
                MailIndexFolder.user_id == user_id
            )
        )
    }
    marks = handled_marks(db, user_id)
    for group in groups:
        folder_id = folders.get((group.place.account_id, group.place.folder))
        if folder_id is None:
            continue
        query = select(func.count()).where(
            MailIndexMessage.folder_id == folder_id, _key_matches(group.key)
        )
        if group.place.action == "star":
            query = query.where(~(literal("\\Flagged") == any_(MailIndexMessage.flags)))
        elif group.place.action == "handled":
            query = query.where(~is_handled(marks.get(group.place.account_id, STAR)))
        group.now = db.scalar(query) or 0
        # A message taken back is back in the folder: it disagrees once, as undone.
        group.left = (
            db.scalar(
                query.where(
                    MailIndexMessage.received >= now - WINDOW,
                    MailIndexMessage.received < now - SETTLE,
                    or_(
                        MailIndexMessage.message_id.is_(None),
                        MailIndexMessage.message_id.not_in(group.undone),
                    ),
                )
            )
            or 0
        )


def _leaves(node: object) -> Iterable[dict[str, Any]]:
    if not isinstance(node, dict):
        return
    for combined in ("and", "or"):
        for each in node.get(combined) or ():
            yield from _leaves(each)
    if "not" in node:
        yield from _leaves(node["not"])
    elif "type" in node:
        yield node


def _named(spec: dict[str, Any]) -> set[Key]:
    """The keys a filter's criterion names anywhere."""
    found: set[Key] = set()
    for leaf in _leaves(spec.get("criterion")):
        args = leaf.get("args") or {}
        kind = leaf.get("type")
        if kind == "list_is":
            found.add(Key("list", str(args.get("list_id", "")).lower()))
        elif kind == "from_is":
            found.add(Key("from", str(args.get("addr", "")).lower()))
        elif kind == "from_is_any":
            found.update(Key("from", str(a).lower()) for a in args.get("addrs") or ())
        elif kind == "from_domain":
            found.add(Key("domain", str(args.get("domain", "")).lower()))
    return found


@dataclass(frozen=True, slots=True)
class _Existing:
    id: int
    spec: dict[str, Any]


def _filters_on(db: Session, user_id: int) -> dict[tuple[int, str], list[_Existing]]:
    """The filters of each account's folders, by account and the folder's segments joined: the
    account's own rule sets, and on INBOX those for all accounts (under account 0)."""
    rows = db.execute(
        select(RuleSet.account_id, RuleSet.folder, Filter.id, Filter.spec)
        .join(Filter, Filter.rule_set_id == RuleSet.id)
        .where(RuleSet.user_id == user_id, RuleSet.kind == "user")
    )
    found: dict[tuple[int, str], list[_Existing]] = defaultdict(list)
    for account_id, folder, filter_id, spec in rows:
        found[(account_id or 0, "\x00".join(folder))].append(_Existing(filter_id, spec))
    return found


def _on_folder(
    filters: dict[tuple[int, str], list[_Existing]], account_id: int, folder: str
) -> list[_Existing]:
    """The filters that run on the account's folder: its own rule sets', and on INBOX those of
    the rule sets for all accounts."""
    return [
        each
        for (account, joined), kept in filters.items()
        if joined
        and (account == account_id or (account == 0 and folder.upper() == "INBOX"))
        and names(folder, joined.split("\x00"))
        for each in kept
    ]


def _dismissed(db: Session, user_id: int) -> list[SuggestionDismissal]:
    return list(
        db.scalars(select(SuggestionDismissal).where(SuggestionDismissal.user_id == user_id))
    )


def dismissed(group_place: _Place, key: Key, dismissals: Iterable[SuggestionDismissal]) -> bool:
    return any(
        d.account_id == group_place.account_id
        and d.folder == group_place.folder
        and d.key_kind == key.kind
        and d.key_value == key.value
        and (
            d.action is None
            or (d.action == group_place.action and d.destination == group_place.destination)
        )
        for d in dismissals
    )


def segments(db: Session, user_id: int, account_id: int, path: str) -> list[str]:
    """``path`` split as the account names its folders, guessed from the folders the mail index
    holds: a delimiter whose parent is one of them. The API resolves it against the server's
    listing before a filter is added (``mailroom.suggestions.service``)."""
    paths = set(
        db.scalars(
            select(MailIndexFolder.path).where(
                MailIndexFolder.user_id == user_id, MailIndexFolder.account_id == account_id
            )
        )
    )
    for delimiter in ("/", "."):
        parent, found, _ = path.rpartition(delimiter)
        if found and parent in paths:
            return path.split(delimiter)
    return [path]


def action_spec(action: str, destination: list[str] | None) -> dict[str, Any]:
    if action == "move":
        return {"type": "move_to", "args": {"folder": destination}}
    if action == "handled":
        return {"type": "mark_handled", "args": {}}
    return {"type": action, "args": {}}


def criterion_spec(keys: Sequence[Key]) -> dict[str, Any]:
    if len(keys) > 1:
        return {"type": "from_is_any", "args": {"addrs": sorted(k.value for k in keys)}}
    [key] = keys
    if key.kind == "list":
        return {"type": "list_is", "args": {"list_id": key.value}}
    if key.kind == "from":
        return {"type": "from_is", "args": {"addr": key.value}}
    return {"type": "from_domain", "args": {"domain": key.value}}


def _narrowest(groups: Iterable[_Group]) -> list[_Group]:
    """Of the groups that qualify, per place, the narrowest keys: a list first; a sender whose
    messages a list kept does not cover; a domain only for two senders or more of it, not all
    of them kept on their own, which it then stands for."""
    by_place: dict[_Place, list[_Group]] = defaultdict(list)
    for group in groups:
        by_place[group.place].append(group)
    kept: list[_Group] = []
    for place_groups in by_place.values():
        lists = [g for g in place_groups if g.key.kind == "list"]
        covered = {m for g in lists for m in g.agree}
        senders = [g for g in place_groups if g.key.kind == "from" and not set(g.agree) <= covered]
        alone = {g.key.value for g in senders}
        domains = [
            g
            for g in place_groups
            if g.key.kind == "domain"
            and len(g.senders) >= 2
            and not g.senders <= alone
            and not set(g.agree) <= covered
        ]
        stood_for = {sender for g in domains for sender in g.senders}
        kept += lists + [g for g in senders if g.key.value not in stood_for] + domains
    return kept


def _evidence(groups: Sequence[_Group]) -> list[dict[str, Any]]:
    return _listed(signal for group in groups for signal in group.agree.values())


def _listed(signals: Iterable[TriageSignal]) -> list[dict[str, Any]]:
    """The signals as a suggestion's evidence: newest first, each once, ``MAX_EVIDENCE``."""
    signals = sorted(signals, key=lambda s: s.at, reverse=True)
    seen: set[int] = set()
    found: list[dict[str, Any]] = []
    for signal in signals:
        if signal.id in seen:
            continue
        seen.add(signal.id)
        found.append(
            {
                "at": signal.at.isoformat(),
                "sender": signal.sender,
                "folder": signal.destination or signal.folder,
                "message_id": signal.message_id,
            }
        )
    return found[:MAX_EVIDENCE]


def _proposal(
    db: Session,
    user_id: int,
    groups: Sequence[_Group],
    on_folder: Sequence[_Existing],
) -> Proposal | None:
    place = groups[0].place
    keys = sorted(g.key for g in groups)
    destination = (
        segments(db, user_id, place.account_id, place.destination)
        if place.destination is not None
        else None
    )
    action = action_spec(place.action, destination)
    kind: Literal["new", "extend"] = "new"
    filter_id: int | None = None
    criterion = criterion_spec(keys)
    if all(k.kind == "from" for k in keys):
        for existing in on_folder:
            leaf = existing.spec.get("criterion") or {}
            if leaf.get("type") == "from_is_any" and _same_action(
                existing.spec.get("action"), action, place.destination
            ):
                addrs = sorted({*leaf["args"]["addrs"], *(k.value for k in keys)})
                criterion = {"type": "from_is_any", "args": {"addrs": addrs}}
                action = existing.spec["action"]
                kind, filter_id = "extend", existing.id
                break
    try:
        spec = checked_spec({"criterion": criterion, "action": action})
    except Refusal:
        return None
    agreeing = [s for g in groups for s in g.agree.values()]
    return Proposal(
        account_id=place.account_id,
        folder=place.folder,
        kind=kind,
        keys=keys,
        action=place.action,
        destination=place.destination,
        spec=spec,
        agree=sum(len(g.agree) for g in groups),
        disagree=sum(g.disagree for g in groups),
        evidence=_evidence(groups),
        matching_now=sum(g.now for g in groups),
        first_at=min(s.at for s in agreeing),
        last_at=max(s.at for s in agreeing),
        filter_id=filter_id,
    )


def _same_action(existing: object, proposed: dict[str, Any], destination: str | None) -> bool:
    if not isinstance(existing, dict) or existing.get("type") != proposed["type"]:
        return False
    if proposed["type"] != "move_to":
        return True
    folder = (existing.get("args") or {}).get("folder")
    return destination is not None and isinstance(folder, list) and names(destination, folder)


def compute(db: Session, user_id: int, now: datetime | None = None) -> list[Proposal]:
    """The user's proposals now, best supported first, ``MAX_OPEN`` at most, then those about
    filters (filter health)."""
    now = now or datetime.now(UTC)
    signals = db.scalars(
        select(TriageSignal).where(
            TriageSignal.user_id == user_id,
            TriageSignal.at >= now - WINDOW,
        )
    ).all()
    groups = [g for g in _groups(signals) if g.supported]
    _count_index(db, user_id, groups, now)
    filters = _filters_on(db, user_id)
    dismissals = _dismissed(db, user_id)
    eligible = [
        group
        for group in groups
        if group.qualifies()
        and not dismissed(group.place, group.key, dismissals)
        and group.key
        not in {
            key
            for existing in _on_folder(filters, group.place.account_id, group.place.folder)
            for key in _named(existing.spec)
        }
    ]
    proposals: list[Proposal] = []
    merged: dict[_Place, list[_Group]] = defaultdict(list)
    for group in _narrowest(eligible):
        if group.key.kind == "from":
            merged[group.place].append(group)
            continue
        made = _proposal(db, user_id, [group], [])
        if made is not None:
            proposals.append(made)
    for place, senders in merged.items():
        on_folder = _on_folder(filters, place.account_id, place.folder)
        made = _proposal(db, user_id, senders, on_folder)
        if made is not None:
            proposals.append(made)
    proposals.sort(key=lambda p: (-p.agree, -_timestamp(p.last_at), p.fingerprint))
    # About the filters themselves, few and unranked by agreement: past the cap, never cut by it.
    return proposals[:MAX_OPEN] + _health(db, user_id, signals, dismissals, now)


def _timestamp(at: datetime | None) -> float:
    return at.timestamp() if at is not None else 0


def _health(
    db: Session,
    user_id: int,
    signals: Sequence[TriageSignal],
    dismissals: Sequence[SuggestionDismissal],
    now: datetime,
) -> list[Proposal]:
    """The filter health suggestions (``health``) the user did not dismiss."""
    filters = health.live_filters(db, user_id)
    found = [
        *health.unused(db, user_id, filters, now),
        *health.taken_back(db, user_id, filters, signals, now - WINDOW),
    ]
    return [
        Proposal(
            account_id=each.filter.account_id,
            folder=each.filter.place,
            kind="disable" if each.kind == "disable" else "review",
            keys=[],
            action=each.kind,
            destination=None,
            spec=None,
            agree=len(each.signals),
            disagree=0,
            evidence=_listed(each.signals),
            matching_now=0,
            first_at=min((s.at for s in each.signals), default=None),
            last_at=max((s.at for s in each.signals), default=None),
            filter_id=each.filter.id,
        )
        for each in found
        if not health.dismissed(each, dismissals)
    ]


def _senders_of(keys: Sequence[dict[str, str]] | Sequence[Key]) -> set[str] | None:
    """The senders of a suggestion keyed by senders alone, else None."""
    pairs = [(k.kind, k.value) if isinstance(k, Key) else (k["kind"], k["value"]) for k in keys]
    if not pairs or any(kind != "from" for kind, _ in pairs):
        return None
    return {value for _, value in pairs}


def _grown(
    proposal: Proposal, rows: Iterable[FilterSuggestion], wanted: set[str]
) -> FilterSuggestion | None:
    """The open suggestion ``proposal`` continues with other senders (one joined it, or left):
    the same place, action and filter, a sender in common. It keeps its id, so it is not offered
    again."""
    senders = _senders_of(proposal.keys)
    if senders is None:
        return None
    for row in rows:
        before = _senders_of(row.keys)
        if (
            row.status == "open"
            and row.fingerprint not in wanted
            and before is not None
            and before & senders
            and (row.account_id, row.folder, row.kind, row.action, row.destination, row.filter_id)
            == (
                proposal.account_id,
                proposal.folder,
                proposal.kind,
                proposal.action,
                proposal.destination,
                proposal.filter_id,
            )
        ):
            return row
    return None


def refresh(db: Session, user_id: int, now: datetime | None = None) -> list[int]:
    """Keep the user's suggestions as ``compute`` finds them now: an open one keeps its id while
    it qualifies (a sender suggestion too as senders join or leave it) and goes once it does not;
    an accepted one stays as it is. Announces each new one on ``NOTIFY_CHANNEL``
    (``{"user_id", "suggestion"}``) with the commit, and commits; the ids of the new ones."""
    proposals = compute(db, user_id, now)
    kept = {
        row.fingerprint: row
        for row in db.scalars(select(FilterSuggestion).where(FilterSuggestion.user_id == user_id))
    }
    wanted: set[str] = set()
    new: list[FilterSuggestion] = []
    for proposal in proposals:
        fingerprint = proposal.fingerprint
        row = kept.get(fingerprint)
        if row is not None and row.fingerprint != fingerprint:
            row = None  # taken over meanwhile by a suggestion it grew into
        if row is not None and row.status != "open":
            continue
        if row is None:
            row = _grown(proposal, kept.values(), wanted)
            if row is not None:
                row.fingerprint = fingerprint
        wanted.add(fingerprint)
        fields = {
            "account_id": proposal.account_id,
            "folder": proposal.folder,
            "kind": proposal.kind,
            "filter_id": proposal.filter_id,
            "keys": [key.out() for key in proposal.keys],
            "action": proposal.action,
            "destination": proposal.destination,
            "spec": proposal.spec,
            "agree": proposal.agree,
            "disagree": proposal.disagree,
            "evidence": proposal.evidence,
            "matching_now": proposal.matching_now,
            "first_at": proposal.first_at,
            "last_at": proposal.last_at,
        }
        if row is None:
            row = FilterSuggestion(user_id=user_id, fingerprint=fingerprint, **fields)
            db.add(row)
            new.append(row)
        else:
            for name, value in fields.items():
                setattr(row, name, value)
            row.updated_at = func.now()
    gone = [
        row.id for row in kept.values() if row.status == "open" and row.fingerprint not in wanted
    ]
    if gone:
        db.execute(
            delete(FilterSuggestion).where(
                FilterSuggestion.id.in_(gone), FilterSuggestion.status == "open"
            )
        )
    db.flush()
    for row in new:
        db.execute(
            text("SELECT pg_notify(:channel, :payload)"),
            {
                "channel": NOTIFY_CHANNEL,
                "payload": json.dumps({"user_id": user_id, "suggestion": row.id}),
            },
        )
    db.commit()
    return [row.id for row in new]
