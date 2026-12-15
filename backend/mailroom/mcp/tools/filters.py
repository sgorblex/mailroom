"""The user's rule sets and filters, their dry runs and runs, through ``mailroom.filters.service``;
the filters suggested from their triage, through ``mailroom.suggestions.service``.

Safety (``docs/requirements/mcp.md``): a rule set created here starts disabled; the write tools
change only a disabled rule set ("disable it first"); turning anything on (``rule_set_enable``,
``run_now``, ``account_run_filters``) is a separate, destructive call.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final, Literal

from pydantic import BaseModel, Field, model_validator

from mailroom.filters import service
from mailroom.filters.service import (
    MAX_CHOSEN_FOLDERS,
    MAX_FILTERS,
    FilterFields,
    FilterPatch,
    IntervalMinutes,
    Marker,
    Name,
    RuleSetFields,
    RuleSetPatch,
    Segment,
    Spec,
    Trigger,
)
from mailroom.filters.spec import offered_schema
from mailroom.mcp.envelope import untrusted, wrapped_result
from mailroom.mcp.tool import READ, Arguments, Hints, JsonObject, Tool
from mailroom.mcp.tool import AccountId as BareAccountId
from mailroom.mcp.tools.accounts import NoArguments
from mailroom.suggestions import service as suggestions

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.filters.service import RunOut
    from mailroom.mcp.tool import ToolCall
    from mailroom.suggestions.service import SuggestionOut

RuleSetId = Annotated[int, Field(ge=1, description="A rule set id, from rule_sets_list.")]
FilterId = Annotated[int, Field(ge=1, description="A filter id, from rule_set_get.")]
SuggestionId = Annotated[int, Field(ge=1, description="A suggestion id, from suggestions_list.")]
Folder = Annotated[
    list[Segment],
    Field(
        min_length=1,
        max_length=32,
        description="The folder's path segments, as folders_list gives them.",
    ),
]
Accounts = Annotated[
    BareAccountId | Literal["all"],
    Field(
        description=(
            "An account id, from accounts_list, or all: a rule set run on INBOX of every account "
            "whose Run filters is on."
        )
    ),
]
RunAccount = Annotated[
    BareAccountId | None,
    Field(
        description=(
            "For a rule set for all accounts (account_id all): the account id to run it on, from "
            "accounts_list; for one on chosen folders (sources), the account of the folders to "
            "run it on."
        )
    ),
]
RunFolder = Annotated[
    list[Segment] | None,
    Field(
        default=None,
        min_length=1,
        max_length=32,
        description=(
            "For a rule set on chosen folders (sources): which of them to run it on, with its "
            "account_id."
        ),
    ),
]


class Source(BaseModel):
    """A folder of one of the user's accounts that a rule set on chosen folders runs on."""

    account_id: BareAccountId
    folder: Folder


Sources = Annotated[
    list[Source],
    Field(
        min_length=1,
        max_length=MAX_CHOSEN_FOLDERS,
        description=(
            "With account_id all, in place of folder: the folders, of any of the user's "
            "accounts, the rule set runs on, each on its own (its own runs and history). New "
            "mail is seen at once in INBOX, within 5 minutes elsewhere."
        ),
    ),
]
FilterSpec = Annotated[
    Spec, Field(description="A filter spec: criterion and action (filter_schema).")
]

_INTERVAL = "Minutes between runs: for trigger scheduled only, and required there."
_MARKER = (
    "Limit the rule set to marked messages, whose mark the run clears once its filters have "
    "acted: none (every message), handled (the Handled mark, as each account keeps it: "
    "accounts_list's handled) or starred (the star, whatever Handled is kept as). For 'only "
    "marked' pick handled."
)
_TRIGGER = (
    "automatic (new_mail, its former name, is taken too): when something concerning the rule set "
    "happens in its folder: new mail at once, a mark (read, star, Handled...) its filters read "
    "after about 10 s, another rule set's moves or marks; changes by other apps or the server "
    "are found within seconds in INBOX, within 5 minutes elsewhere. scheduled: every "
    "interval_minutes, needed only by filters on a message's age (older_than, older_than_days, "
    "older_than_age), whose matches change with time alone. manual: only on run_now."
)

RUN_FILTERS_OFF_NOTE: Final = (
    "Run filters is off for this account, so the rule set will not run until it is turned on "
    "(account_run_filters)."
)
RUN_FILTERS_OFF_EVERYWHERE_NOTE: Final = (
    "Run filters is off for every account, so the rule set will not run until it is turned on "
    "for one (account_run_filters)."
)


RUN_FILTERS_OFF_SOURCES_NOTE: Final = (
    "Run filters is off for every account of its folders, so the rule set will not run until it "
    "is turned on for one (account_run_filters)."
)


class RuleSetArguments(Arguments):
    rule_set_id: RuleSetId


class RuleSetRunArguments(RuleSetArguments):
    account_id: RunAccount = None
    folder: RunFolder = None


class RuleSetsListArguments(Arguments):
    account_id: Accounts


class FilterArguments(Arguments):
    filter_id: FilterId


class RuleSetCreateArguments(Arguments):
    account_id: Accounts
    name: Name
    folder: Folder | None = Field(
        default=None, description="The folder's path segments; INBOX for account_id all."
    )
    sources: Sources | None = None
    trigger: Trigger = Field(description=_TRIGGER)
    interval_minutes: IntervalMinutes | None = Field(default=None, description=_INTERVAL)
    marker: Marker = Field(default="none", description=_MARKER)

    @model_validator(mode="after")
    def _one_place(self) -> RuleSetCreateArguments:
        if (self.folder is None) == (self.sources is None):
            msg = "give folder, or sources (with account_id all) for a rule set on chosen folders"
            raise ValueError(msg)
        return self


class RuleSetUpdateArguments(Arguments):
    """Only the fields given change. Leaving ``scheduled`` drops the interval."""

    rule_set_id: RuleSetId
    name: Name | None = None
    folder: Folder | None = None
    sources: Sources | None = None
    trigger: Trigger | None = Field(default=None, description=_TRIGGER)
    interval_minutes: IntervalMinutes | None = Field(default=None, description=_INTERVAL)
    marker: Marker | None = Field(default=None, description=_MARKER)


class FilterAddArguments(Arguments):
    rule_set_id: RuleSetId
    name: Name
    enabled: bool = True
    spec: FilterSpec


class FilterUpdateArguments(Arguments):
    """Only the fields given change."""

    filter_id: FilterId
    name: Name | None = None
    enabled: bool | None = None
    spec: FilterSpec | None = None


class FiltersReorderArguments(Arguments):
    rule_set_id: RuleSetId
    filter_ids: list[FilterId] = Field(
        max_length=1000,
        description="Every filter of the rule set, each once, in the new order.",
    )


class RunsListArguments(Arguments):
    rule_set_id: RuleSetId
    limit: int = Field(default=20, ge=1, le=100, description="How many runs, newest first.")


class SuggestionArguments(Arguments):
    suggestion_id: SuggestionId


class SuggestionAcceptArguments(SuggestionArguments):
    rule_set_id: RuleSetId | None = Field(
        default=None,
        description=(
            "For a new filter: a disabled rule set on the suggestion's folder to add it to; "
            "without it, a new disabled automatic rule set is made there."
        ),
    )


class SuggestionDismissArguments(SuggestionArguments):
    every_action: bool = Field(
        default=False,
        description=(
            "Never suggest anything again for its senders, lists or domains, whatever the "
            "action; without it, only this action is not suggested again."
        ),
    )


def _suggestion(found: SuggestionOut) -> JsonObject:
    """A suggestion as a tool answers it: what came from mail (its keys, the senders of its
    evidence) in the envelope. No spec, which holds the same addresses and List-Ids bare:
    suggestion_accept adds the filter by id."""
    out = found.model_dump(mode="json", exclude={"name", "offered", "folder_path", "spec"})
    out["keys"] = [{"kind": key["kind"], "value": untrusted(key["value"])} for key in out["keys"]]
    out["evidence"] = [{**item, "sender": untrusted(item["sender"])} for item in out["evidence"]]
    return out


def _run(run: RunOut) -> JsonObject:
    """A run as a tool answers it: the mail's senders and subjects in the envelope."""
    out = run.model_dump(mode="json")
    out["result"] = wrapped_result(out["result"])
    return out


async def _filter_schema(_args: NoArguments, _call: ToolCall) -> JsonObject:
    return offered_schema()


async def _rule_sets_list(args: RuleSetsListArguments, call: ToolCall) -> JsonObject:
    listed = await call.db(
        lambda db: service.rule_sets(call.ctx, db, call.user_id, args.account_id)
    )
    return {"rule_sets": [rule_set.model_dump(mode="json") for rule_set in listed]}


async def _rule_set_get(args: RuleSetArguments, call: ToolCall) -> JsonObject:
    detail = await call.db(
        lambda db: service.rule_set_detail(call.ctx, db, call.user_id, args.rule_set_id)
    )
    return detail.model_dump(mode="json")


async def _runs_list(args: RunsListArguments, call: ToolCall) -> JsonObject:
    listed = await call.db(
        lambda db: service.runs(call.ctx, db, call.user_id, args.rule_set_id, args.limit)
    )
    return {"runs": [_run(run) for run in listed]}


async def _rule_set_create(args: RuleSetCreateArguments, call: ToolCall) -> JsonObject:
    fields = RuleSetFields(
        **args.model_dump(exclude={"account_id"}),
        enabled=False,
    )
    detail = await call.db(
        lambda db: service.add_rule_set(
            call.ctx, db, call.user_id, args.account_id, fields, via="mcp"
        )
    )
    return detail.model_dump(mode="json")


async def _rule_set_update(args: RuleSetUpdateArguments, call: ToolCall) -> JsonObject:
    patch = RuleSetPatch.model_validate(
        args.model_dump(exclude_unset=True, exclude={"rule_set_id"})
    )
    changed = await call.db(
        lambda db: service.change_rule_set(
            call.ctx, db, call.user_id, args.rule_set_id, patch, disabled_only=True, via="mcp"
        )
    )
    return changed.model_dump(mode="json")


async def _rule_set_disable(args: RuleSetArguments, call: ToolCall) -> JsonObject:
    changed = await call.db(
        lambda db: service.change_rule_set(
            call.ctx, db, call.user_id, args.rule_set_id, RuleSetPatch(enabled=False), via="mcp"
        )
    )
    return changed.model_dump(mode="json")


async def _rule_set_delete(args: RuleSetArguments, call: ToolCall) -> JsonObject:
    await call.db(
        lambda db: service.remove_rule_set(
            call.ctx, db, call.user_id, args.rule_set_id, disabled_only=True, via="mcp"
        )
    )
    return {"deleted": True, "rule_set_id": args.rule_set_id}


async def _filter_add(args: FilterAddArguments, call: ToolCall) -> JsonObject:
    fields = FilterFields(name=args.name, enabled=args.enabled, spec=args.spec)
    added = await call.db(
        lambda db: service.add_filter(
            call.ctx, db, call.user_id, args.rule_set_id, fields, disabled_only=True, via="mcp"
        )
    )
    return added.model_dump(mode="json")


async def _filter_update(args: FilterUpdateArguments, call: ToolCall) -> JsonObject:
    patch = FilterPatch.model_validate(args.model_dump(exclude_unset=True, exclude={"filter_id"}))
    changed = await call.db(
        lambda db: service.change_filter(
            call.ctx, db, call.user_id, args.filter_id, patch, disabled_only=True, via="mcp"
        )
    )
    return changed.model_dump(mode="json")


async def _filter_delete(args: FilterArguments, call: ToolCall) -> JsonObject:
    await call.db(
        lambda db: service.remove_filter(
            call.ctx, db, call.user_id, args.filter_id, disabled_only=True, via="mcp"
        )
    )
    return {"deleted": True, "filter_id": args.filter_id}


async def _filters_reorder(args: FiltersReorderArguments, call: ToolCall) -> JsonObject:
    ordered = await call.db(
        lambda db: service.reorder_filters(
            call.ctx,
            db,
            call.user_id,
            args.rule_set_id,
            args.filter_ids,
            disabled_only=True,
            via="mcp",
        )
    )
    return {"filters": [row.model_dump(mode="json") for row in ordered]}


async def _dry_run(args: RuleSetRunArguments, call: ToolCall) -> JsonObject:
    run = await call.db(
        lambda db: service.dry_run(
            call.ctx, db, call.user_id, args.rule_set_id, args.account_id, args.folder, via="mcp"
        )
    )
    return _run(run)


async def _rule_set_enable(args: RuleSetArguments, call: ToolCall) -> JsonObject:
    def enable(db: Session) -> JsonObject:
        changed = service.change_rule_set(
            call.ctx, db, call.user_id, args.rule_set_id, RuleSetPatch(enabled=True), via="mcp"
        )
        out: JsonObject = {"rule_set": changed.model_dump(mode="json")}
        running = service.running_accounts(db, call.user_id)
        if isinstance(changed.account_id, int):
            if not service.run_filters(call.ctx, db, call.user_id, changed.account_id):
                out["note"] = RUN_FILTERS_OFF_NOTE
        elif changed.sources is not None:
            if not any(source.account_id in running for source in changed.sources):
                out["note"] = RUN_FILTERS_OFF_SOURCES_NOTE
        elif not running:
            out["note"] = RUN_FILTERS_OFF_EVERYWHERE_NOTE
        return out

    return await call.db(enable)


async def _run_now(args: RuleSetRunArguments, call: ToolCall) -> JsonObject:
    queued = await call.db(
        lambda db: service.run_now(
            call.ctx, db, call.user_id, args.rule_set_id, args.account_id, args.folder, via="mcp"
        )
    )
    if isinstance(queued, list):
        return {"runs": [_run(run) for run in queued]}
    return _run(queued)


async def _suggestions_list(_args: NoArguments, call: ToolCall) -> JsonObject:
    listed = await call.db(
        lambda db: suggestions.suggestions(db, call.user_id, call.ctx.reach.account_ids)
    )
    return {"suggestions": [_suggestion(found) for found in listed]}


ACCEPTED_NOTE: Final = (
    "The filter is in a disabled rule set: dry_run it, then rule_set_enable it once the user "
    "agrees."
)


async def _suggestion_accept(args: SuggestionAcceptArguments, call: ToolCall) -> JsonObject:
    accepted = await call.db(
        lambda db: suggestions.accept(
            call.ctx,
            db,
            call.user_id,
            args.suggestion_id,
            args.rule_set_id,
            via="mcp",
            disabled_only=True,
        )
    )
    return {**accepted.model_dump(mode="json"), "note": ACCEPTED_NOTE}


async def _suggestion_dismiss(args: SuggestionDismissArguments, call: ToolCall) -> JsonObject:
    await call.db(
        lambda db: suggestions.dismiss(
            db,
            call.user_id,
            args.suggestion_id,
            call.ctx.reach.account_ids,
            every_action=args.every_action,
        )
    )
    return {"dismissed": True, "suggestion_id": args.suggestion_id}


_DISABLED_ONLY = " Only on a disabled rule set: rule_set_disable it first."
_PUBLIC_PROVIDERS = (
    " A public mail provider's whole domain (gmail.com, outlook.com…) is refused in from_domain, "
    "from_contains and from_matches: filter its sender with from_is. move_to_account names "
    "another of the user's accounts, never the rule set's own, and not in a rule set for all "
    "accounts."
)

FILTER_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="filter_schema",
        title="Filter spec schema",
        description=(
            "The JSON Schema (draft 2020-12) of a filter spec: a criterion (from, subject, "
            "flags, dates…, combined with and/or/not) and an action (move_to, star, trash…)."
        ),
        group="filters_read",
        arguments=NoArguments,
        hints=READ,
        run=_filter_schema,
    ),
    Tool(
        name="rule_sets_list",
        title="List rule sets",
        description=(
            "An account's rule sets, oldest first, without their filters; account_id all lists "
            "the rule sets for all accounts. A rule set runs its enabled filters, in order, on "
            "one folder, on its trigger."
        ),
        group="filters_read",
        arguments=RuleSetsListArguments,
        hints=READ,
        run=_rule_sets_list,
    ),
    Tool(
        name="rule_set_get",
        title="Get a rule set",
        description=(
            "A rule set (its folder, trigger, marker, whether it is enabled and, when the app "
            "turned it off, disabled_reason) with all its filters, in order, disabled ones too. "
            "Each filter's matches_30d counts the messages it acted on in real runs over the last "
            "30 days, kept across edits; updated_at is its last edit."
        ),
        group="filters_read",
        arguments=RuleSetArguments,
        hints=READ,
        run=_rule_set_get,
    ),
    Tool(
        name="runs_list",
        title="List runs",
        description=(
            "A rule set's runs, newest first, dry runs too: the account each ran on, when, what "
            "started it (cause: arrival for new mail, mark, rule_set for another rule set's run, "
            "named in woken_by_rule_set, with depth its place in the chain and chain_stopped "
            "when the chain stopped there at 5, schedule, or user or agent for run_now and "
            "dry_run), what each filter matched, and any error. Senders and subjects come from "
            "mail, in untrusted_email tags."
        ),
        group="filters_read",
        arguments=RunsListArguments,
        hints=READ,
        run=_runs_list,
    ),
    Tool(
        name="suggestions_list",
        title="List filter suggestions",
        description=(
            "Filters Mailroom suggests from the user's own triage (what they moved, deleted, "
            "starred or marked Handled, sender by sender), best supported first. kind new: a "
            "filter to add on folder of account_id, doing action (to destination); extend: "
            "senders to add to filter_id; disable: filter_id acted on nothing for 90 days; "
            "review: the user keeps taking back filter_id's moves. agree and disagree count the "
            "messages for and against it, matching_now what it would match now; evidence lists "
            "the messages it rests on, each ref for message_read where the mail index still has "
            "it. Senders and lists come from mail, in untrusted_email tags. Nothing is done "
            "until it is accepted."
        ),
        group="filters_read",
        arguments=NoArguments,
        hints=READ,
        run=_suggestions_list,
    ),
    Tool(
        name="rule_set_create",
        title="Create a rule set",
        description=(
            "Create a rule set on an account folder. It always starts disabled: add filters, "
            "dry_run it, then rule_set_enable it. With account_id all it runs on INBOX of every "
            "account whose Run filters is on, each on its own: a move to a named folder fails "
            "on an account without that folder (no folder is created); trash and junk without "
            "a folder go to each account's own. With account_id all and sources in place of "
            "folder it runs on those folders, of any accounts, each on its own."
        ),
        group="filters_write",
        arguments=RuleSetCreateArguments,
        hints=Hints(),
        run=_rule_set_create,
    ),
    Tool(
        name="rule_set_update",
        title="Update a rule set",
        description=(
            "Change a rule set's name, folder (sources, for one on chosen folders), trigger or "
            "marker." + _DISABLED_ONLY
        ),
        group="filters_write",
        arguments=RuleSetUpdateArguments,
        hints=Hints(),
        run=_rule_set_update,
    ),
    Tool(
        name="rule_set_disable",
        title="Disable a rule set",
        description="Disable a rule set: it stops running, and can then be edited.",
        group="filters_write",
        arguments=RuleSetArguments,
        hints=Hints(idempotent=True),
        run=_rule_set_disable,
    ),
    Tool(
        name="rule_set_delete",
        title="Delete a rule set",
        description="Delete a rule set with its filters and run history." + _DISABLED_ONLY,
        group="filters_write",
        arguments=RuleSetArguments,
        hints=Hints(destructive=True),
        run=_rule_set_delete,
    ),
    Tool(
        name="filter_add",
        title="Add a filter",
        description=(
            f"Add a filter after the rule set's last one ({MAX_FILTERS} at most). The spec is "
            "checked as filter_schema describes it." + _PUBLIC_PROVIDERS + _DISABLED_ONLY
        ),
        group="filters_write",
        arguments=FilterAddArguments,
        hints=Hints(),
        run=_filter_add,
    ),
    Tool(
        name="filter_update",
        title="Update a filter",
        description="Change a filter's name, enabled or spec." + _PUBLIC_PROVIDERS + _DISABLED_ONLY,
        group="filters_write",
        arguments=FilterUpdateArguments,
        hints=Hints(),
        run=_filter_update,
    ),
    Tool(
        name="filter_delete",
        title="Delete a filter",
        description="Delete a filter; the rest close up." + _DISABLED_ONLY,
        group="filters_write",
        arguments=FilterArguments,
        hints=Hints(destructive=True),
        run=_filter_delete,
    ),
    Tool(
        name="filters_reorder",
        title="Reorder filters",
        description=(
            "Put a rule set's filters in a new order, listing every one of them once."
            + _DISABLED_ONLY
        ),
        group="filters_write",
        arguments=FiltersReorderArguments,
        hints=Hints(),
        run=_filters_reorder,
    ),
    Tool(
        name="suggestion_accept",
        title="Accept a filter suggestion",
        description=(
            "Do what a suggestion proposes: a new one's filter goes into rule_set_id (a disabled "
            "rule set on its folder) or into a new disabled automatic rule set there; an extend "
            "one's senders are added to its filter, and a disable one's filter is turned off, "
            "both only on a disabled rule set (rule_set_disable it first). A review one is only "
            "to show the user. Nothing runs until rule_set_enable: confirm with the user first."
        ),
        group="filters_write",
        arguments=SuggestionAcceptArguments,
        hints=Hints(),
        run=_suggestion_accept,
    ),
    Tool(
        name="suggestion_dismiss",
        title="Dismiss a filter suggestion",
        description=(
            "Dismiss a suggestion: it is not suggested again; with every_action, nothing more "
            "is suggested for its senders or lists (for a disable or review one: nothing more "
            "about its filter). Only when the user says so."
        ),
        group="filters_write",
        arguments=SuggestionDismissArguments,
        hints=Hints(),
        run=_suggestion_dismiss,
    ),
    Tool(
        name="dry_run",
        title="Dry run a rule set",
        description=(
            "Run a rule set's enabled filters without acting, on its folder's newest messages, "
            "and report what each would match; enabled or not, nothing changes. A rule set for "
            "all accounts needs account_id. One dry run at a time per user. Senders and subjects "
            "come from mail, in untrusted_email tags."
        ),
        group="filters_run",
        arguments=RuleSetRunArguments,
        hints=Hints(read_only=True, open_world=True),
        run=_dry_run,
    ),
    Tool(
        name="rule_set_enable",
        title="Enable a rule set",
        description=(
            "Enable a rule set: from now on it acts on the account's mail on its trigger, while "
            "the account's Run filters is on (the result says when it is off); an automatic one "
            "also runs once at once, on the mail already there. Dry run it and "
            "confirm with the user first. A rule set the app turned off (disabled_reason) needs "
            "the user to check why before it is enabled again."
        ),
        group="filters_run",
        arguments=RuleSetArguments,
        hints=Hints(destructive=True, idempotent=True),
        run=_rule_set_enable,
    ),
    Tool(
        name="run_now",
        title="Run a rule set now",
        description=(
            "Queue a real run of an enabled rule set: its filters act on the folder's mail. A "
            "rule set for all accounts runs on account_id, or without it on every account whose "
            "Run filters is on, a run each, and answers {runs: [...]}; any other answers its "
            "run. Refused while the account's Run filters is off, for "
            "a disabled rule set, and while a run of it is already waiting. Confirm with the "
            "user first."
        ),
        group="filters_run",
        arguments=RuleSetRunArguments,
        hints=Hints(destructive=True),
        run=_run_now,
    ),
)
