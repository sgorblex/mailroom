"""A user's filters as every front end handles them: the folders and Run filters switch of their
accounts, rule sets per account folder, their ordered filters, dry runs, Run now and the run
history. Only the user's own: another user's id is ``not_found``. Raises
``mailroom.errors.Refusal``.

Specification: ``docs/requirements/filters.md``.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Any, Final, Literal

from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator
from sqlalchemy import exists, func, or_, select

from mailroom.accounts import app_data
from mailroom.accounts.handled import handled_mark
from mailroom.accounts.service import Via, account_among, require_account
from mailroom.config.features import features_from_env
from mailroom.errors import Refusal, mail_refusal
from mailroom.filters.changes import names
from mailroom.filters.providers import covers_public_provider, names_public_provider
from mailroom.filters.runs import (
    DryRunBusy,
    RunCause,
    RunRefused,
    dry_run_result,
    dry_run_slot,
    enabled_filters,
    matches_counted,
    prune_runs,
    run_filters_on,
    runs_of,
)
from mailroom.filters.spec import InvalidSpecError, hidden_criterion, normalized_spec
from mailroom.filters.transfers import (
    check_rule_set_targets,
    check_targets,
    inbox_folded,
    moving_beyond,
)
from mailroom.filters.wake import SOME_MARK, concerns
from mailroom.mail import service as mail_service
from mailroom.models import (
    Filter,
    FilterRun,
    MailIndexFolder,
    RuleFolderStatus,
    RuleSet,
    RuleSetFolder,
)
from mailroom.models.filters import NO_CHOSEN_FOLDERS, on_chosen_folders, runs_on
from mailroom.worker.tasks import queue_rule_folder_check, queue_run
from mailroom_core.config import MAX_SAFE_INTEGER

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.store import UserAccounts
    from mailroom.context import AppContext
    from mailroom.errors import RefusalKind
    from mailroom_core.mail import HandledMark

logger = logging.getLogger(__name__)

Trigger = Annotated[
    Literal["automatic", "scheduled", "manual"],
    BeforeValidator(lambda value: "automatic" if value == "new_mail" else value),
]
"""What starts a rule set's runs; ``new_mail`` is what ``automatic`` was called, taken from a client
that has not read the new name."""
RunTrigger = Literal["automatic", "scheduled", "manual", "new_mail"]
"""What started a run, as it recorded it: ``new_mail`` before ``automatic`` was so called."""
Marker = Annotated[
    Literal["none", "starred", "handled"],
    BeforeValidator(lambda value: "starred" if value == "star" else value),
]
"""The mark a rule set limits itself to, cleared once its filters acted (``RuleSet.marker``);
``star`` is what ``starred`` was called, taken from a client that has not read the new names."""
Segment = Annotated[str, Field(min_length=1, max_length=255, pattern=r"^[^\x00-\x1f\x7f]+$")]
Name = Annotated[str, Field(min_length=1, max_length=200)]
IntervalMinutes = Annotated[int, Field(ge=1, le=7 * 24 * 60)]
Spec = dict[str, Any]

MAX_FILTERS: Final = 100
"""Filters per rule set; the web app's Add filter stops there too."""

ALL_ACCOUNTS: Final = "all"
"""In place of an account id: a rule set for every account of the user's, run on each one whose
Run filters is on, on INBOX only (``RuleSet.account_id`` null)."""
Accounts = int | Literal["all"]
"""An account id, or ``ALL_ACCOUNTS``."""
INBOX: Final = ("INBOX",)
MAX_CHOSEN_FOLDERS: Final = 50
"""Folders a rule set on chosen folders runs on, at most."""


Folder = Annotated[list[Segment], Field(min_length=1, max_length=32)]
"""Path segments, as the REST folder picker lists them (``account_folders``) and MCP's
``folders_list`` gives them as ``segments``: mailroom-core's LIST through ``mailroom.mail.service``,
split on the server's delimiter."""


class ChosenFolder(BaseModel):
    """A folder of one of the user's accounts that a rule set on chosen folders runs on."""

    account_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]
    folder: Folder


ChosenFolders = Annotated[list[ChosenFolder], Field(min_length=1, max_length=MAX_CHOSEN_FOLDERS)]


class RuleSetFields(BaseModel):
    name: Name
    folder: Folder | None = None
    """The folder of the account, or INBOX for all accounts. Required but with ``sources``."""
    sources: ChosenFolders | None = None
    """For ``all`` in place of the account, in place of ``folder``: the folders of any of the
    user's accounts the rule set runs on, each on its own."""
    trigger: Trigger
    interval_minutes: IntervalMinutes | None = None
    """``scheduled`` only, and required there."""
    marker: Marker = "none"
    """``handled`` only where the account's server can keep its mark (``handled_unsupported``)."""
    enabled: bool = False

    @model_validator(mode="after")
    def _one_place(self) -> RuleSetFields:
        if (self.folder is None) == (self.sources is None):
            msg = "give folder, or sources for a rule set on chosen folders"
            raise ValueError(msg)
        return self


class RuleSetPatch(BaseModel):
    """Only the fields present change. Leaving ``scheduled`` drops the interval."""

    name: Name | None = None
    folder: Folder | None = None
    sources: ChosenFolders | None = None
    """A rule set on chosen folders' new list of them."""
    trigger: Trigger | None = None
    interval_minutes: IntervalMinutes | None = None
    marker: Marker | None = None
    enabled: bool | None = None
    schedule_kept: bool | None = None
    """Declining (or taking back) the web's offer to switch a scheduled rule set to automatic."""


class FilterRowOut(BaseModel):
    id: int
    rule_set_id: int
    position: int
    name: str
    enabled: bool
    spec: Spec
    created_at: datetime
    updated_at: datetime
    """The user's last edit of its name, spec or switch; a reorder leaves it."""


class FilterOut(FilterRowOut):
    matches_30d: int
    """Messages it acted on in real runs over the last 30 days (UTC), whatever its spec was then:
    an edit keeps the count."""


class RuleSetOut(BaseModel):
    id: int
    account_id: Accounts
    """``all`` for a rule set run on every account whose Run filters is on, or on chosen folders."""
    folder: list[str]
    """Empty for a rule set on chosen folders."""
    sources: list[ChosenFolder] | None = None
    """The folders of a rule set on chosen folders; None for any other."""
    name: str
    trigger: Trigger
    interval_minutes: int | None
    marker: Marker
    enabled: bool
    disabled_reason: str | None
    """Why the app turned it off (``<code>: <message>``: ``copied_not_removed``,
    ``in_both_accounts``, ``move_target_removed``), until the user turns it on."""
    schedule_kept: bool
    """The user chose to keep its schedule: no offer to switch it to ``automatic``."""
    created_at: datetime
    updated_at: datetime

    @field_validator("account_id", mode="before")
    @classmethod
    def _all_accounts(cls, value: object) -> object:
        return ALL_ACCOUNTS if value is None else value


class FilterBrief(BaseModel):
    """A filter as a rule set's list gives it: what the web's search of rule sets reads."""

    name: str
    enabled: bool
    spec: Spec


class RuleSetListed(RuleSetOut):
    filters: list[FilterBrief]
    """In order, disabled ones too."""


class RuleSetDetail(RuleSetOut):
    filters: list[FilterOut]
    """In order, disabled ones too."""
    automatic_misses_marks: bool
    """Whether, ``automatic``, it would miss marks other apps set that it reads (its marker, or a
    filter's criterion, disabled ones included): on a folder but INBOX that the mail index does
    not keep, of an account whose server is not known to offer CONDSTORE (no HIGHESTMODSEQ read of
    any of its folders yet), only new mail there is seen. Whatever its trigger."""


class FilterFields(BaseModel):
    name: Name
    enabled: bool = True
    spec: Spec
    """A filter spec (``mailroom_core.filters.json_schema``); kept as the filter engine
    serialises it."""


class FilterPatch(BaseModel):
    name: Name | None = None
    enabled: bool | None = None
    spec: Spec | None = None


class WokenBy(BaseModel):
    """The rule set whose run's actions woke a run."""

    id: int
    name: str


class RunOut(BaseModel):
    id: int
    rule_set_id: int
    account_id: int
    """The account it ran on: its rule set's, or one of an all-accounts rule set's."""
    folder: list[str] | None
    """For a rule set on chosen folders, the folder it ran on; null for any other rule set."""
    trigger: RunTrigger
    cause: RunCause | None
    """What queued it (``FilterRun.cause``); null for a Run now or dry run older than it."""
    woken_by_rule_set: WokenBy | None = None
    """For ``cause`` ``rule_set``: the rule set whose run woke it, while that run is kept and the
    rule set is the caller's to see."""
    depth: int
    """Its place in a chain of runs waking one another: 0 unless a run woke it."""
    chain_stopped: bool
    """Its actions concerned rule sets it did not wake, its chain having reached the limit (5)."""
    dry_run: bool
    created_at: datetime
    started_at: datetime | None
    """None while queued."""
    finished_at: datetime | None
    result: dict[str, Any] | None
    error: str | None


def _rule_set_out(rule_set: RuleSet) -> RuleSetOut:
    out = RuleSetOut.model_validate(rule_set, from_attributes=True)
    if on_chosen_folders(rule_set):
        out.sources = [
            ChosenFolder(account_id=chosen.account_id, folder=chosen.folder)
            for chosen in rule_set.chosen
        ]
    return out


def _filters_out(db: Session, rows: Sequence[Filter]) -> list[FilterOut]:
    counted = matches_counted(db, [row.id for row in rows])
    return [
        FilterOut(
            **FilterRowOut.model_validate(row, from_attributes=True).model_dump(),
            matches_30d=counted.get(row.id, 0),
        )
        for row in rows
    ]


def _filter_out(db: Session, row: Filter) -> FilterOut:
    return _filters_out(db, [row])[0]


def _run_out(run: FilterRun, woken_by: WokenBy | None = None) -> RunOut:
    out = RunOut.model_validate(run, from_attributes=True)
    out.woken_by_rule_set = woken_by
    return out


def _cause(via: Via) -> RunCause:
    """Who asked for a Run now or a dry run."""
    return "user" if via == "web" else "agent"


def _detail(db: Session, rule_set: RuleSet) -> RuleSetDetail:
    rows = _filters_of(db, rule_set.id)
    return RuleSetDetail(
        **_rule_set_out(rule_set).model_dump(),
        filters=_filters_out(db, rows),
        automatic_misses_marks=_misses_marks(db, rule_set, [row.spec for row in rows]),
    )


def _misses_marks(db: Session, rule_set: RuleSet, specs: Sequence[dict[str, Any]]) -> bool:
    """``RuleSetDetail.automatic_misses_marks``: the folder's marks are seen by the index's sync
    (its rows' flags), by INBOX's watch, or by the status check's HIGHESTMODSEQ, else not at all.
    On chosen folders, whether it would on one of them."""
    if on_chosen_folders(rule_set):
        return any(
            _folder_misses_marks(db, rule_set, specs, chosen.account_id, list(chosen.folder))
            for chosen in rule_set.chosen
        )
    if rule_set.account_id is None:
        return False
    return _folder_misses_marks(db, rule_set, specs, rule_set.account_id, list(rule_set.folder))


def _folder_misses_marks(
    db: Session,
    rule_set: RuleSet,
    specs: Sequence[dict[str, Any]],
    account_id: int,
    folder: list[str],
) -> bool:
    if len(folder) == 1 and folder[0].upper() == "INBOX":
        return False
    if not concerns(SOME_MARK, rule_set, specs, handled_mark(db, rule_set.user_id, account_id)):
        return False
    of_account = (
        MailIndexFolder.user_id == rule_set.user_id,
        MailIndexFolder.account_id == account_id,
    )
    if features_from_env().mail:
        enabled = select(MailIndexFolder.path).where(*of_account, MailIndexFolder.enabled)
        indexed = db.scalars(enabled)
        if any(names(inbox_folded(path), folder) for path in indexed):
            return False
    checked = (
        RuleFolderStatus.user_id == rule_set.user_id,
        RuleFolderStatus.account_id == account_id,
    )
    condstore = db.scalar(
        select(
            or_(
                exists().where(*of_account, MailIndexFolder.highest_modseq.is_not(None)),
                exists().where(*checked, RuleFolderStatus.highest_modseq.is_not(None)),
            )
        )
    )
    return not condstore


def _log(event: str, user_id: int, via: Via, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, "via": via, **extra})


def owned_rule_set(
    ctx: AppContext, db: Session, user_id: int, rule_set_id: int, *, lock: bool = False
) -> RuleSet:
    """The user's rule set, or ``not_found``; their hidden ones (``mailroom.filters.mute``) are
    not found either, nor those beyond the caller's reach (one for all accounts, when it leaves
    accounts out, or one moving mail to an account it leaves out). ``lock``: hold its row until
    commit (any change to it or its filters)."""
    statement = select(RuleSet).where(
        RuleSet.id == rule_set_id,
        RuleSet.user_id == user_id,
        RuleSet.kind == "user",
        ctx.reach.covers(RuleSet.account_id),
    )
    if lock:
        statement = statement.with_for_update()
    rule_set = db.scalar(statement)
    if rule_set is None or moving_beyond(db, ctx.reach, [rule_set.id]):
        raise Refusal("not_found", "rule_set_not_found", "No such rule set")
    return rule_set


def owned_filter(
    ctx: AppContext, db: Session, user_id: int, filter_id: int
) -> tuple[Filter, RuleSet]:
    """The user's filter and its rule set, the latter locked; or ``not_found``."""
    rule_set_id = db.scalar(
        select(Filter.rule_set_id)
        .join(RuleSet, RuleSet.id == Filter.rule_set_id)
        .where(Filter.id == filter_id, RuleSet.user_id == user_id, RuleSet.kind == "user")
    )
    if rule_set_id is None:
        raise _filter_not_found()
    rule_set = owned_rule_set(ctx, db, user_id, rule_set_id, lock=True)
    row = db.get(Filter, filter_id)
    if row is None:  # removed meanwhile
        raise _filter_not_found()
    return row, rule_set


def _filter_not_found() -> Refusal:
    return Refusal("not_found", "filter_not_found", "No such filter")


def refuse_enabled(rule_set: RuleSet) -> None:
    """Refuse a change to an enabled rule set: the way to change one is disable, edit, dry run,
    enable. For front ends that must not change what may be running (the web app may)."""
    if rule_set.enabled:
        raise Refusal("conflict", "rule_set_enabled", "Disable the rule set first")


def _owned_for_change(
    ctx: AppContext, db: Session, user_id: int, rule_set_id: int, *, disabled_only: bool
) -> RuleSet:
    rule_set = owned_rule_set(ctx, db, user_id, rule_set_id, lock=True)
    if disabled_only:
        refuse_enabled(rule_set)
    return rule_set


def _filters_of(db: Session, rule_set_id: int) -> list[Filter]:
    return list(
        db.scalars(
            select(Filter).where(Filter.rule_set_id == rule_set_id).order_by(Filter.position)
        )
    )


def check_schedule(trigger: str, interval_minutes: int | None) -> None:
    """An ``interval_minutes`` exactly when ``scheduled``."""
    if (trigger == "scheduled") != (interval_minutes is not None):
        msg = "A scheduled rule set needs interval_minutes; other triggers take none."
        raise Refusal("invalid", "invalid_rule_set", msg)


def check_mark(ctx: AppContext, user_id: int, account_id: int, mark: HandledMark, via: Via) -> None:
    """Refuse (``handled_unsupported``) a Handled mark the account's server cannot keep; a mailbox
    failure while asking is refused as the mail client's. The star is kept by every server."""
    if mark.kind == "keyword" and not mail_service.keywords(ctx, user_id, account_id, via=via):
        msg = "This account's server keeps no keywords, so it cannot keep Handled as one."
        raise Refusal("invalid", "handled_unsupported", msg)
    if mark.kind == "label" and not mail_service.gmail(ctx, user_id, account_id, via=via):
        msg = "Only Gmail keeps labels, so this account cannot keep Handled as one."
        raise Refusal("invalid", "handled_unsupported", msg)


def check_handled_kept(
    ctx: AppContext, db: Session, user_id: int, account_id: int | frozenset[int] | None, via: Via
) -> None:
    """Refuse (``check_mark``) Handled, as a marker or an action, on an account whose server cannot
    keep it as the account does: the rule set's own, or each of a rule set on chosen folders
    (``runs_on``). One for all accounts takes it: where a server cannot keep it, it matches
    nothing there, and a filter marking it fails there."""
    if account_id is None:
        return
    accounts = sorted(account_id) if isinstance(account_id, frozenset) else [account_id]
    marks = {each: handled_mark(db, user_id, each) for each in accounts}
    # Not idle in a transaction, a row locked, while the mailbox answers.
    db.commit()
    for each, mark in marks.items():
        check_mark(ctx, user_id, each, mark, via)


def check_to_sort(ctx: AppContext, user_id: int, account_id: int, via: Via) -> None:
    """Refuse a To sort action (``to_sort_unsupported``) on an account whose server keeps no
    keywords; a mailbox failure while asking is refused as the mail client's."""
    if not mail_service.keywords(ctx, user_id, account_id, via=via):
        msg = "This account's server cannot keep the To sort keyword: use Handled instead."
        raise Refusal("invalid", "to_sort_unsupported", msg)


_TO_SORT_ACTIONS: Final = frozenset({"mark_to_sort", "unmark_to_sort"})
_HANDLED_ACTIONS: Final = frozenset({"mark_handled", "unmark_handled"})


def has_node(node: object, types: frozenset[str]) -> bool:
    """Whether a node of one of ``types`` is anywhere in ``node``, a filter spec or a part."""
    if isinstance(node, list):
        return any(has_node(each, types) for each in node)
    if isinstance(node, dict):
        return node.get("type") in types or any(has_node(v, types) for v in node.values())
    return False


def _marking(spec: Spec, stored: Spec | None = None) -> frozenset[str]:
    """Those of the actions that mark To sort or Handled which ``spec`` has and ``stored``, the
    filter's own spec before, did not: refused, as a Handled marker is, on an account whose
    server cannot keep them (their criteria only match nothing there)."""
    before = {} if stored is None else stored.get("action")
    return frozenset(
        kind
        for kinds in (_TO_SORT_ACTIONS, _HANDLED_ACTIONS)
        if has_node(spec.get("action"), kinds) and not has_node(before, kinds)
        for kind in kinds
    )


def _check_marking(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account_id: int | frozenset[int] | None,
    marking: frozenset[str],
    via: Via,
) -> None:
    if marking & _HANDLED_ACTIONS:
        check_handled_kept(ctx, db, user_id, account_id, via)
    if marking & _TO_SORT_ACTIONS:
        if account_id is None:
            raise _to_sort_all_accounts()
        db.commit()  # as above
        for each in sorted(account_id) if isinstance(account_id, frozenset) else [account_id]:
            check_to_sort(ctx, user_id, each, via)


def _to_sort_all_accounts() -> Refusal:
    msg = "To sort is kept per account: a rule set for all accounts takes Handled instead."
    return Refusal("invalid", "to_sort_unsupported", msg)


def _chosen(accounts: UserAccounts, sources: Sequence[ChosenFolder]) -> list[RuleSetFolder]:
    """The folders of a rule set on chosen folders, each of an account among the user's
    (``account_among``), INBOX in capitals, each once, in the order given."""
    chosen: dict[tuple[int, tuple[str, ...]], RuleSetFolder] = {}
    for source in sources:
        account_among(accounts, source.account_id)
        folder = _folded(source.folder)
        chosen.setdefault(
            (source.account_id, tuple(folder)),
            RuleSetFolder(account_id=source.account_id, folder=folder),
        )
    return list(chosen.values())


def _inbox_only(folder: Sequence[str]) -> list[str]:
    """An all-accounts rule set's folder: INBOX, or ``all_accounts_inbox_only``."""
    if len(folder) != 1 or folder[0].upper() != "INBOX":
        msg = "A rule set for all accounts runs on INBOX only."
        raise Refusal("invalid", "all_accounts_inbox_only", msg)
    return list(INBOX)


PUBLIC_PROVIDER_TEXT: Final = (
    "A sender filter cannot name a public mail provider's whole domain, whose addresses are "
    "anyone's: use from_is with the address."
)


def _provider_leaf(criterion: Spec) -> bool:
    """Whether ``criterion``, a leaf, catches a public mail provider's whole domain: a
    ``from_domain`` on one, a ``from_contains`` or ``from_matches`` naming one
    (``mailroom.filters.providers``)."""
    args = criterion.get("args")
    if not isinstance(args, dict):
        return False
    match criterion.get("type"), args.get("domain"), args.get("addr"), args.get("pattern"):
        case "from_domain", str(domain), _, _:
            subdomains = args.get("incl_subdomains") is True
            return covers_public_provider(domain, subdomains=subdomains)
        case "from_contains", _, str(text), _:
            return names_public_provider(text, pattern=False)
        case "from_matches", _, _, str(pattern):
            return names_public_provider(pattern, pattern=True)
    return False


def _provider_domains(node: object) -> bool:
    """Whether a leaf anywhere in ``node`` catches a public mail provider (``_provider_leaf``)."""
    if isinstance(node, list):
        return any(_provider_domains(item) for item in node)
    if not isinstance(node, dict):
        return False
    return _provider_leaf(node) or any(_provider_domains(value) for value in node.values())


def _same_spec(normalized: Spec, stored: Spec | None) -> bool:
    if stored is None:
        return False
    try:
        return normalized == normalized_spec(stored)
    except InvalidSpecError:
        return False


def checked_spec(spec: Spec, *, stored: Spec | None = None) -> Spec:
    """``spec`` as the filter engine serialises it, or ``invalid_spec``; ``hidden_criterion`` for
    a criterion the app keeps for its own rule sets (``mailroom.filters.spec.HIDDEN_CRITERIA``);
    ``public_provider_domain`` for a sender criterion on a public mail provider's whole domain
    (``_provider_leaf``), unless ``spec`` is ``stored``, the filter's own spec an edit keeps."""
    try:
        normalized = normalized_spec(spec)
    except InvalidSpecError as exc:
        raise Refusal("invalid", "invalid_spec", str(exc)) from None
    hidden = hidden_criterion(normalized.get("criterion"))
    if hidden is not None:
        msg = f"{hidden} is kept for the app's own rule sets: a filter cannot use it."
        raise Refusal("invalid", "hidden_criterion", msg)
    if _provider_domains(normalized.get("criterion")) and not _same_spec(normalized, stored):
        raise Refusal("invalid", "public_provider_domain", PUBLIC_PROVIDER_TEXT)
    return normalized


def account_folders(ctx: AppContext, user_id: int, account_id: int) -> list[list[str]]:
    """The account's selectable folders, each as its path segments split on the server's
    delimiter (``["Archive", "2026"]``), in mailroom-core's order: ``mailroom.mail.service``'s
    listing, under the mail pool's gates and deadline, as MCP's ``folders_list`` gives them;
    without the label Handled is kept as."""
    require_account(ctx, user_id, account_id)  # a plain 404, as the filters' other routes
    listed = mail_service.folders(ctx, user_id, account_id, counts=False)
    with ctx.session_maker() as db:
        mark = handled_mark(db, user_id, account_id)
    label = mark.name if mark.kind == "label" else None
    return [mail_service.folder_segments(folder) for folder in listed if folder.path != label]


def run_filters(ctx: AppContext, db: Session, user_id: int, account_id: int) -> bool:
    """The account's Run filters switch (off until turned on)."""
    require_account(ctx, user_id, account_id)
    return app_data.run_filters_by_account(db, user_id).get(account_id, False)


def set_run_filters(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account_id: int,
    *,
    on: bool,
    via: Via = "web",
) -> bool:
    """Turn the account's Run filters switch ``on`` or off; the new state. Turning it on is refused
    to a caller beyond whose reach it would move mail (``run_filters_out_of_reach``)."""
    require_account(ctx, user_id, account_id)
    if on:
        _refuse_runs_beyond(ctx, db, user_id, account_id)
    app_data.set_run_filters(db, user_id, account_id, run_filters=on)
    _log("run_filters_changed", user_id, via, account_id=account_id, run_filters=on)
    return on


def _refuse_runs_beyond(ctx: AppContext, db: Session, user_id: int, account_id: int) -> None:
    """Refuse to start the enabled rule sets that run on the account, those for all accounts too,
    while one moves mail to an account beyond the caller's reach."""
    if not ctx.reach.narrowed:
        return
    running = db.scalars(
        select(RuleSet.id).where(
            RuleSet.user_id == user_id,
            RuleSet.enabled,
            or_(RuleSet.account_id == account_id, RuleSet.account_id.is_(None)),
        )
    )
    if moving_beyond(db, ctx.reach, list(running)):
        msg = (
            "Rule sets running on this account move mail to an account beyond this app: only "
            "the user can turn Run filters on."
        )
        raise Refusal("invalid", "run_filters_out_of_reach", msg)


def _require_every_account(ctx: AppContext) -> None:
    """Refuse the rule sets for all accounts to a caller that reaches only some of them."""
    if ctx.reach.narrowed:
        msg = "Rule sets for all accounts are beyond this app: it has only some of the accounts."
        raise Refusal("invalid", "all_accounts_out_of_reach", msg)


def running_accounts(db: Session, user_id: int) -> list[int]:
    """The user's accounts whose Run filters is on, in id order: where an all-accounts rule set
    runs."""
    on = app_data.run_filters_by_account(db, user_id)
    return sorted(account for account, running in on.items() if running)


def rule_sets(ctx: AppContext, db: Session, user_id: int, account: Accounts) -> list[RuleSetOut]:
    """The account's rule sets, or the all-accounts ones (``ALL_ACCOUNTS``), oldest first, without
    their filters; never the hidden ones."""
    if isinstance(account, int):
        require_account(ctx, user_id, account)
        of_account = RuleSet.account_id == account
    else:
        _require_every_account(ctx)
        of_account = RuleSet.account_id.is_(None)
    rows = db.scalars(
        select(RuleSet)
        .where(RuleSet.user_id == user_id, of_account, RuleSet.kind == "user")
        .order_by(RuleSet.id)
    )
    listed = list(rows)
    beyond = moving_beyond(db, ctx.reach, [row.id for row in listed])
    return [_rule_set_out(row) for row in listed if row.id not in beyond]


def rule_sets_with_filters(
    ctx: AppContext, db: Session, user_id: int, account: Accounts
) -> list[RuleSetListed]:
    """``rule_sets``, each with its filters' names, switches and specs (``FilterBrief``)."""
    listed = rule_sets(ctx, db, user_id, account)
    filters: dict[int, list[FilterBrief]] = {rule_set.id: [] for rule_set in listed}
    if filters:
        rows = db.scalars(
            select(Filter)
            .where(Filter.rule_set_id.in_(filters))
            .order_by(Filter.rule_set_id, Filter.position)
        )
        for row in rows:
            filters[row.rule_set_id].append(FilterBrief.model_validate(row, from_attributes=True))
    return [
        RuleSetListed(**rule_set.model_dump(), filters=filters[rule_set.id]) for rule_set in listed
    ]


def add_rule_set(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account: Accounts,
    fields: RuleSetFields,
    *,
    via: Via = "web",
) -> RuleSetDetail:
    """A rule set on a folder of the account, on INBOX of every account (``ALL_ACCOUNTS``:
    ``all_accounts_inbox_only`` for another folder), or with ``ALL_ACCOUNTS`` and ``sources`` on
    those folders of the user's accounts (``_chosen``). A ``handled`` marker is checked
    (``check_handled_kept``)."""
    account_id = account if isinstance(account, int) else None
    if account_id is not None:
        loaded = None
        require_account(ctx, user_id, account_id)
    else:
        _require_every_account(ctx)
        loaded = ctx.accounts(user_id)
    check_schedule(fields.trigger, fields.interval_minutes)
    values = fields.model_dump(exclude={"folder", "sources"})
    chosen: list[RuleSetFolder] = []
    if fields.sources is not None:
        if loaded is None:
            msg = "Only a rule set for all accounts takes sources: create it under all."
            raise Refusal("invalid", "sources_need_all_accounts", msg)
        chosen = _chosen(loaded, fields.sources)
        values["folder"] = []
    elif account_id is None:
        values["folder"] = _inbox_only(fields.folder or [])
    else:
        values["folder"] = fields.folder
    if fields.marker == "handled":
        runs = frozenset(each.account_id for each in chosen) if chosen else account_id
        check_handled_kept(ctx, db, user_id, runs, via)
    rule_set = RuleSet(user_id=user_id, account_id=account_id, chosen=chosen, **values)
    db.add(rule_set)
    db.commit()
    db.refresh(rule_set)
    _log("rule_set_added", user_id, via, account_id=account_id, rule_set_id=rule_set.id)
    return _detail(db, rule_set)


def rule_set_detail(ctx: AppContext, db: Session, user_id: int, rule_set_id: int) -> RuleSetDetail:
    """The rule set with its filters, in order."""
    return _detail(db, owned_rule_set(ctx, db, user_id, rule_set_id))


def change_rule_set(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    patch: RuleSetPatch,
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> RuleSetOut:
    """Change the fields ``patch`` sets (a None one stays, but for ``interval_minutes``).
    ``disabled_only``: refuse an enabled rule set (``refuse_enabled``). A marker changed to
    ``handled``, and an all-accounts rule set's folder, are checked as a new rule set's are;
    turning it on checks its filters' moves to another account again (``check_targets``) and
    clears its ``disabled_reason``. A rule set on chosen folders takes new ``sources``, checked
    as a new one's are, its filters' moves and marks too (only it takes them:
    ``not_on_chosen_folders``; nor does it take a ``folder``). An ``automatic`` one turned on, or
    switched to it while on, runs once at once (``_run_once``)."""
    # Loaded before the rule set is locked: not to wait on a second connection while holding one.
    targets = ctx.accounts(user_id) if patch.enabled or patch.sources is not None else None
    chosen = None if patch.sources is None or targets is None else _chosen(targets, patch.sources)
    if patch.marker == "handled" or chosen is not None:
        current = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
        if chosen is not None and targets is not None:
            _check_chosen_change(ctx, db, user_id, current, chosen, targets, via)
        runs = runs_on(current) if chosen is None else _accounts_of(chosen)
        if (patch.marker or current.marker) == "handled" and (
            current.marker != "handled" or chosen is not None
        ):
            check_handled_kept(ctx, db, user_id, runs, via)
    rule_set = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
    changes = patch.model_dump(exclude_unset=True, exclude={"sources"})
    for field in ("name", "folder", "trigger", "marker", "enabled", "schedule_kept"):
        if changes.get(field, None) is None:
            changes.pop(field, None)
    if on_chosen_folders(rule_set) and "folder" in changes:
        msg = "A rule set on chosen folders takes sources, not a folder."
        raise Refusal("invalid", "on_chosen_folders", msg)
    if rule_set.account_id is None and "folder" in changes:
        changes["folder"] = _inbox_only(changes["folder"])
    if chosen is not None:
        # The folders kept keep their rows: a new row for one would be written before the old
        # one is deleted, the same folder twice.
        kept = {(row.account_id, tuple(row.folder)): row for row in rule_set.chosen}
        rule_set.chosen = [kept.get((row.account_id, tuple(row.folder)), row) for row in chosen]
    if targets is not None and changes.get("enabled") and not rule_set.enabled:
        if on_chosen_folders(rule_set) and not rule_set.chosen:
            msg = "This rule set has no folder left to run on: choose one first."
            raise Refusal("invalid", NO_CHOSEN_FOLDERS, msg)
        check_rule_set_targets(targets, rule_set, enabled_filters(db, rule_set.id))
        changes["disabled_reason"] = None
    trigger = changes.get("trigger", rule_set.trigger)
    if trigger != "scheduled" and "interval_minutes" not in changes:
        changes["interval_minutes"] = None
    check_schedule(trigger, changes.get("interval_minutes", rule_set.interval_minutes))
    woken = rule_set.trigger != "automatic" or not rule_set.enabled
    for field, value in changes.items():
        setattr(rule_set, field, value)
    if woken and rule_set.trigger == "automatic" and rule_set.enabled:
        _run_once(db, user_id, rule_set, via)
    db.commit()
    db.refresh(rule_set)
    _log(
        "rule_set_changed",
        user_id,
        via,
        account_id=rule_set.account_id,
        rule_set_id=rule_set.id,
    )
    return _rule_set_out(rule_set)


def _accounts_of(chosen: Sequence[RuleSetFolder]) -> frozenset[int]:
    return frozenset(each.account_id for each in chosen)


def _check_chosen_change(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set: RuleSet,
    chosen: Sequence[RuleSetFolder],
    accounts: UserAccounts,
    via: Via,
) -> None:
    """Refuse new chosen folders for a rule set not on chosen folders (``not_on_chosen_folders``),
    and those its filters' moves to another account or marks could not act on, as a new filter's
    (``check_targets``, ``_check_marking``)."""
    if not on_chosen_folders(rule_set):
        msg = "Only a rule set on chosen folders takes sources."
        raise Refusal("invalid", "not_on_chosen_folders", msg)
    runs = _accounts_of(chosen)
    specs = [row.spec for row in _filters_of(db, rule_set.id)]
    for spec in specs:
        check_targets(accounts, spec, runs)
    marking = frozenset().union(*(_marking(spec) for spec in specs))
    if marking:
        _check_marking(ctx, db, user_id, runs, marking, via)


def _run_once(db: Session, user_id: int, rule_set: RuleSet, via: Via) -> None:
    """Queue a run of the ``automatic`` rule set just turned on or switched to it, as a Run now (on
    each account whose Run filters is on, for all accounts): it wakes for what changes from now on,
    and the mail already in its folder, arrived while it was off say, would otherwise wait for
    that. None where one waits already. The account's folder check is queued first: its first look
    at a folder off the index wakes the folder's rule sets as mail arriving, and done before the
    run, that wake finds the run waiting and joins it instead of running the rule set again."""
    places = _places(db, user_id, _every_place(rule_set, running_accounts(db, user_id)))
    for account_id in dict.fromkeys(account_id for account_id, _ in places):
        queue_rule_folder_check(db, user_id, account_id)
    for account_id, chosen in places:
        queue_run(db, rule_set, account_id, "manual", cause=_cause(via), chosen=chosen)


Place = tuple[int, list[str] | None]
"""Where a run acts: an account, and for a rule set on chosen folders, the folder there."""


def _every_place(rule_set: RuleSet, running: Sequence[int]) -> list[Place]:
    """Every place the rule set runs on: its account, each of the ``running`` accounts (for all
    accounts), or each chosen folder."""
    if on_chosen_folders(rule_set):
        return [(chosen.account_id, list(chosen.folder)) for chosen in rule_set.chosen]
    if rule_set.account_id is None:
        return [(account_id, None) for account_id in running]
    return [(rule_set.account_id, None)]


def _places(db: Session, user_id: int, places: Sequence[Place]) -> list[Place]:
    """Those of ``places`` whose account's Run filters is on."""
    on = app_data.run_filters_by_account(db, user_id)
    return [(account_id, chosen) for account_id, chosen in places if on.get(account_id, False)]


def remove_rule_set(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> None:
    """Remove the rule set with its filters and runs."""
    rule_set = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
    db.delete(rule_set)
    db.commit()
    _log("rule_set_removed", user_id, via, account_id=rule_set.account_id, rule_set_id=rule_set_id)


def add_filter(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    fields: FilterFields,
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> FilterOut:
    """Add a filter after the rule set's last one. One that marks or unmarks Handled is checked
    as a Handled marker is (``check_handled_kept``), To sort likewise; one that moves to another
    account, its target (``check_targets``)."""
    accounts = ctx.accounts(user_id)  # before the rule set is locked, as in ``change_rule_set``
    rule_set = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
    spec = checked_spec(fields.spec)
    check_targets(accounts, spec, runs_on(rule_set))
    marking = _marking(spec)
    if marking:
        _check_marking(ctx, db, user_id, runs_on(rule_set), marking, via)
        rule_set = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
    count, last = db.execute(
        select(func.count(), func.max(Filter.position)).where(Filter.rule_set_id == rule_set.id)
    ).one()
    if count >= MAX_FILTERS:
        msg = f"A rule set holds {MAX_FILTERS} filters at most."
        raise Refusal("invalid", "too_many_filters", msg)
    row = Filter(
        rule_set_id=rule_set.id,
        position=0 if last is None else last + 1,
        name=fields.name,
        enabled=fields.enabled,
        spec=spec,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    _log("filter_added", user_id, via, rule_set_id=rule_set.id, filter_id=row.id)
    return _filter_out(db, row)


def change_filter(
    ctx: AppContext,
    db: Session,
    user_id: int,
    filter_id: int,
    patch: FilterPatch,
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> FilterOut:
    """Change the fields ``patch`` sets (a None one stays). A spec changed to mark or unmark
    Handled or To sort, or to move to another account, is checked as a new filter's is; so is the
    spec of a filter turned on, whose target may have gone while it was off."""
    # Before the rule set is locked, as in ``change_rule_set``.
    targets = ctx.accounts(user_id) if patch.spec is not None or patch.enabled else None
    row, rule_set = owned_filter(ctx, db, user_id, filter_id)
    if disabled_only:
        refuse_enabled(rule_set)
    spec = None if patch.spec is None else checked_spec(patch.spec, stored=row.spec)
    if targets is not None and (spec is not None or (patch.enabled and not row.enabled)):
        check_targets(targets, spec or row.spec, runs_on(rule_set))
    marking = frozenset() if spec is None else _marking(spec, row.spec)
    if marking:
        _check_marking(ctx, db, user_id, runs_on(rule_set), marking, via)
        row, rule_set = owned_filter(ctx, db, user_id, filter_id)
        if disabled_only:
            refuse_enabled(rule_set)
    if patch.name is not None:
        row.name = patch.name
    if patch.enabled is not None:
        row.enabled = patch.enabled
    if spec is not None:
        row.spec = spec
    if db.is_modified(row):
        row.updated_at = func.clock_timestamp()
    db.commit()
    db.refresh(row)
    _log("filter_changed", user_id, via, rule_set_id=rule_set.id, filter_id=row.id)
    return _filter_out(db, row)


def remove_filter(
    ctx: AppContext,
    db: Session,
    user_id: int,
    filter_id: int,
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> None:
    """Remove the filter; the rest close up."""
    row, rule_set = owned_filter(ctx, db, user_id, filter_id)
    if disabled_only:
        refuse_enabled(rule_set)
    db.delete(row)
    db.flush()
    for position, rest in enumerate(_filters_of(db, rule_set.id)):
        rest.position = position
    db.commit()
    _log("filter_removed", user_id, via, rule_set_id=rule_set.id, filter_id=filter_id)


def reorder_filters(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    filter_ids: list[int],
    *,
    disabled_only: bool = False,
    via: Via = "web",
) -> list[FilterOut]:
    """Put the rule set's filters in the order of ``filter_ids``: every one of them, each once."""
    rule_set = _owned_for_change(ctx, db, user_id, rule_set_id, disabled_only=disabled_only)
    rows = {row.id: row for row in _filters_of(db, rule_set.id)}
    if len(filter_ids) != len(rows) or set(filter_ids) != rows.keys():
        msg = "List every filter of the rule set, each once."
        raise Refusal("invalid", "invalid_order", msg)
    for position, filter_id in enumerate(filter_ids):
        rows[filter_id].position = position
    db.commit()
    _log("filters_reordered", user_id, via, rule_set_id=rule_set.id)
    return _filters_out(db, _filters_of(db, rule_set.id))


_DRY_RUN_KIND: Final[dict[str, RefusalKind]] = {
    "account_not_found": "not_found",
    "invalid_spec": "invalid",
    "match_timeout": "invalid",
    "dry_run_timeout": "timeout",
    "run_failed": "failed",
}
"""The kind of a dry run's refusal; any other code is a mailbox failure's (``mail_refusal``)."""


def _dry_run_refusal(refusal: RunRefused) -> Refusal:
    kind = _DRY_RUN_KIND.get(refusal.code)
    if kind is None:
        return mail_refusal(refusal.code, refusal.message)
    # A dry run's missing account (it went after the rule set was found) keeps its code.
    return Refusal(kind, refusal.code, refusal.message, coded=kind == "not_found")


def _account_of_run(accounts: UserAccounts, rule_set: RuleSet, account_id: int | None) -> int:
    """The account a run of ``rule_set`` acts on: its own (``account_id`` None or the same, else
    ``wrong_account``), or for an all-accounts one ``account_id``, one of the user's
    ``accounts`` (``account_required`` when None). The accounts are loaded before the rule set
    is read, not to wait on a second connection while holding one (its row locked, for a
    run)."""
    if rule_set.account_id is not None:
        if account_id not in (None, rule_set.account_id):
            msg = "The rule set runs on another account."
            raise Refusal("invalid", "wrong_account", msg)
        return rule_set.account_id
    if account_id is None:
        msg = "Name the account to run this rule set for all accounts on."
        raise Refusal("invalid", "account_required", msg)
    account_among(accounts, account_id)
    return account_id


def _chosen_places(
    rule_set: RuleSet, account_id: int | None, folder: Sequence[str] | None
) -> list[Place]:
    """The chosen folders of a rule set on them that ``account_id`` and ``folder`` name (either
    None: any), in order: ``folder_not_chosen`` when none, ``account_required`` for a folder
    without its account."""
    if folder is not None and account_id is None:
        msg = "Name the account of the folder."
        raise Refusal("invalid", "account_required", msg)
    wanted = None if folder is None else _folded(folder)
    places: list[Place] = [
        (chosen.account_id, list(chosen.folder))
        for chosen in rule_set.chosen
        if account_id in (None, chosen.account_id)
        and (wanted is None or _folded(chosen.folder) == wanted)
    ]
    if not places:
        msg = "The rule set does not run on that folder."
        raise Refusal("invalid", "folder_not_chosen", msg)
    return places


def _folded(folder: Sequence[str]) -> list[str]:
    """``folder`` with a leading INBOX in capitals, as chosen folders keep it."""
    if folder and folder[0].upper() == "INBOX":
        return ["INBOX", *folder[1:]]
    return list(folder)


def _no_folder(folder: Sequence[str] | None) -> None:
    if folder is not None:
        msg = "Only a rule set on chosen folders runs on a folder named: it runs on its own."
        raise Refusal("invalid", "not_on_chosen_folders", msg)


def dry_run(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    account_id: int | None = None,
    folder: Sequence[str] | None = None,
    *,
    via: Via = "web",
) -> RunOut:
    """Run the enabled filters without acting, on the folder's newest messages, briefly
    (``mailroom.filters.runs.dry_run_result``); the run joins the history, refused or not. An
    all-accounts rule set's on ``account_id`` (``_account_of_run``); one on chosen folders on the
    one ``account_id`` and ``folder`` name (``folder_required`` while they name several). One dry
    run per user at a time: ``busy`` (``dry_run_busy``, not recorded) while another holds the
    slot."""
    accounts = ctx.accounts(user_id)
    rule_set = owned_rule_set(ctx, db, user_id, rule_set_id)
    chosen: list[str] | None = None
    if on_chosen_folders(rule_set):
        if account_id is not None:
            account_among(accounts, account_id)  # not the user's: a 404, before any folder
        places = _chosen_places(rule_set, account_id, folder)
        if len(places) > 1:
            msg = "Name the account and folder to dry-run this rule set on chosen folders on."
            raise Refusal("invalid", "folder_required", msg)
        target, chosen = places[0]
        account_among(accounts, target)
    else:
        _no_folder(folder)
        target = _account_of_run(accounts, rule_set, account_id)
    filters = enabled_filters(db, rule_set.id)
    # Not idle in a transaction while the mailbox answers.
    db.commit()
    try:
        with dry_run_slot(ctx.engine, user_id):
            return _dry_run(ctx, db, user_id, rule_set, (target, chosen), filters, via)
    except DryRunBusy:
        msg = "Another dry run of yours is still going: wait for it to finish."
        raise Refusal("busy", "dry_run_busy", msg) from None


def _dry_run(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set: RuleSet,
    place: Place,
    filters: list[Filter],
    via: Via,
) -> RunOut:
    # Saved only once it has finished, so it is created when it starts, not when it is saved.
    account_id, chosen = place
    started = datetime.now(UTC)
    run = FilterRun(
        rule_set_id=rule_set.id,
        account_id=account_id,
        folder=chosen,
        trigger="manual",
        cause=_cause(via),
        dry_run=True,
        created_at=started,
        started_at=started,
    )
    try:
        run.result = dry_run_result(ctx, user_id, rule_set, filters, account_id, chosen)
    except RunRefused as refusal:
        run.error = refusal.error
        run.finished_at = datetime.now(UTC)
        _record_run(db, run)
        _log("dry_run", user_id, via, rule_set_id=rule_set.id, run_id=run.id, outcome=refusal.code)
        raise _dry_run_refusal(refusal) from None
    run.finished_at = datetime.now(UTC)
    _record_run(db, run)
    _log("dry_run", user_id, via, rule_set_id=rule_set.id, run_id=run.id, outcome="ok")
    return _run_out(run)


def _record_run(db: Session, run: FilterRun) -> None:
    db.add(run)
    db.flush()
    prune_runs(db, run.rule_set_id, run.account_id, chosen=run.folder)
    db.commit()


def run_now(
    ctx: AppContext,
    db: Session,
    user_id: int,
    rule_set_id: int,
    account_id: int | None = None,
    folder: Sequence[str] | None = None,
    *,
    via: Via = "web",
) -> RunOut | list[RunOut]:
    """Queue a run for the worker: on the rule set's account, or for an all-accounts rule set on
    ``account_id``, else on each account whose Run filters is on (``_account_of_run`` for the
    account named); for one on chosen folders, on those ``account_id`` and ``folder`` name, each
    folder by default (``_chosen_places``). Refused while that Run filters is off (every one,
    for several), for a disabled rule set, and while a run of it is already waiting on each
    place. The run queued; for a rule set for all accounts or on chosen folders, the list of
    the runs queued."""
    loaded = ctx.accounts(user_id)
    rule_set = owned_rule_set(ctx, db, user_id, rule_set_id, lock=True)
    places: list[Place]
    if on_chosen_folders(rule_set):
        if account_id is not None:
            account_among(loaded, account_id)  # not the user's: a 404, before any folder
        named = _chosen_places(rule_set, account_id, folder)
        places = _places(db, user_id, named)
        if not places:
            msg = "Run filters is off for every account of its folders: turn it on for one."
            raise Refusal("invalid", "run_filters_off", msg)
    elif rule_set.account_id is None and account_id is None:
        _no_folder(folder)
        places = [(account, None) for account in running_accounts(db, user_id)]
        if not places:
            msg = "Run filters is off for every account: turn it on for one to run this rule set."
            raise Refusal("invalid", "run_filters_off", msg)
    else:
        _no_folder(folder)
        target = _account_of_run(loaded, rule_set, account_id)
        if not run_filters_on(db, user_id, target):
            msg = "Run filters is off for this account: turn it on to run its rule sets."
            raise Refusal("invalid", "run_filters_off", msg)
        places = [(target, None)]
    if not rule_set.enabled:
        raise Refusal("invalid", "rule_set_disabled", "Enable the rule set to run it.")
    queued = [
        queue_run(db, rule_set, account, "manual", cause=_cause(via), chosen=chosen)
        for account, chosen in places
    ]
    run_ids = [run_id for run_id in queued if run_id is not None]
    if not run_ids:
        raise Refusal("conflict", "run_pending", "A run of this rule set is already waiting.")
    db.commit()
    rows = db.scalars(select(FilterRun).where(FilterRun.id.in_(run_ids)).order_by(FilterRun.id))
    out = [_run_out(run) for run in rows]
    for run in out:
        _log(
            "run_requested",
            user_id,
            via,
            rule_set_id=rule_set.id,
            account_id=run.account_id,
            run_id=run.id,
        )
    return out if rule_set.account_id is None else out[0]


def runs(ctx: AppContext, db: Session, user_id: int, rule_set_id: int, limit: int) -> list[RunOut]:
    """The rule set's newest ``limit`` runs, newest first."""
    rule_set = owned_rule_set(ctx, db, user_id, rule_set_id)
    listed = runs_of(db, rule_set.id, limit)
    wakers = _wakers(ctx, db, user_id, [run.woken_by for run in listed if run.woken_by is not None])
    return [_run_out(run, wakers.get(run.woken_by)) for run in listed]


def _wakers(
    ctx: AppContext, db: Session, user_id: int, run_ids: Sequence[int]
) -> dict[int | None, WokenBy]:
    """The rule sets of the runs ``run_ids``, by run, those the caller may see only (as
    ``owned_rule_set``)."""
    if not run_ids:
        return {}
    rows = db.execute(
        select(FilterRun.id, RuleSet.id, RuleSet.name)
        .join(RuleSet, RuleSet.id == FilterRun.rule_set_id)
        .where(
            FilterRun.id.in_(set(run_ids)),
            RuleSet.user_id == user_id,
            RuleSet.kind == "user",
            ctx.reach.covers(RuleSet.account_id),
        )
    ).all()
    hidden = moving_beyond(db, ctx.reach, [rule_set_id for _, rule_set_id, _ in rows])
    return {
        run_id: WokenBy(id=rule_set_id, name=name)
        for run_id, rule_set_id, name in rows
        if rule_set_id not in hidden
    }
