"""Another mail client's filters brought in as a rule set: a Sieve script (Roundcube, Fastmail,
Proton, any ManageSieve server) or Thunderbird's ``msgFilterRules.dat``. ``import_draft`` reads the
text into the filters it can say, each checked as an added filter is, and the rules it cannot;
``import_rule_set`` creates them as one disabled, automatic rule set on the account's INBOX.

Specification: ``docs/requirements/filters.md`` (Import).
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Annotated, Final, Literal

from pydantic import BaseModel, Field

from mailroom.accounts.service import Via, require_account
from mailroom.errors import Refusal
from mailroom.filters import service
from mailroom.filters.imports.sieve import SieveSyntaxError, sieve_filters
from mailroom.filters.imports.thunderbird import ThunderbirdSyntaxError, thunderbird_filters
from mailroom.filters.service import INBOX, MAX_FILTERS, Name, Spec
from mailroom.mail import service as mail_service
from mailroom.models import Filter, RuleSet

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.orm import Session

    from mailroom.context import AppContext
    from mailroom.filters.imports.common import Imported

logger = logging.getLogger(__name__)

MAX_IMPORT_BYTES: Final = 256 * 1024
"""Text an import reads, at most: far above any hand-kept filter list."""

Format = Literal["sieve", "thunderbird"]


class ImportText(BaseModel):
    format: Format
    """``sieve``: a Sieve script; ``thunderbird``: Thunderbird's ``msgFilterRules.dat``."""
    text: Annotated[str, Field(min_length=1, max_length=MAX_IMPORT_BYTES)]


class ImportRequest(ImportText):
    name: Name
    """The new rule set's."""


class DraftFilter(BaseModel):
    name: str
    enabled: bool
    """Off where the other client had it off."""
    spec: Spec
    left_out: list[str]
    """Actions of it that no filter action does: the filter does the rest."""
    missing_folders: list[list[str]]
    """Folders it moves to that the account does not list (yet)."""


class SkippedRule(BaseModel):
    name: str
    code: str
    """``unsupported``: it holds what a filter cannot say (``reason``); ``no_action``: it does
    nothing a filter does; ``too_many_filters``: past
    ``MAX_FILTERS``; else the code of the app's refusal of its spec
    (``public_provider_domain``…)."""
    reason: str
    """What it holds that a filter cannot say, or the refusal's message."""


class ImportDraft(BaseModel):
    filters: list[DraftFilter]
    """In the other client's order."""
    skipped: list[SkippedRule]


def _short(name: str) -> str:
    return name.strip()[:200] or "Imported filter"


def _resolver(listed: list[tuple[str, list[str]]]) -> Callable[[str], list[str]]:
    """A Sieve ``fileinto`` name (the server's own path, ``INBOX.Lists`` or ``Lists/Work``) as the
    account's folder of that path, of that path in other case, or split on the account's
    delimiter."""
    exact = dict(listed)
    folded = {path.casefold(): segments for path, segments in listed}
    delimiters = [path[len(segments[0])] for path, segments in listed if len(segments) > 1]
    delimiter = max(set(delimiters), key=delimiters.count) if delimiters else "/"

    def folder(name: str) -> list[str]:
        found = exact.get(name) or folded.get(name.casefold())
        if found is not None:
            return found
        return [segment for segment in name.split(delimiter) if segment] or [name]

    return folder


def _moves(action: Spec) -> list[list[str]]:
    if "seq" in action:
        return [folder for step in action["seq"] for folder in _moves(step)]
    if action.get("type") == "move_to":
        return [list(action["args"]["folder"])]
    return []


def _imported(body: ImportText, folder: Callable[[str], list[str]]) -> list[Imported]:
    try:
        if body.format == "sieve":
            return sieve_filters(body.text, folder)
        return thunderbird_filters(body.text)
    except (SieveSyntaxError, ThunderbirdSyntaxError) as exc:
        msg = f"This is not a {_FORMATS[body.format]} the app can read: {exc}."
        raise Refusal("invalid", "import_unreadable", msg) from None


_FORMATS: Final = {"sieve": "Sieve script", "thunderbird": "Thunderbird filter file"}


def import_draft(ctx: AppContext, user_id: int, account_id: int, body: ImportText) -> ImportDraft:
    """The filters ``body`` holds as this app's, for the account: each spec checked as an added
    filter's is (``service.checked_spec``), a refusal skipping it; past ``MAX_FILTERS``, the rest
    skipped. The account's folders are listed to name a Sieve script's and spot missing ones."""
    require_account(ctx, user_id, account_id)
    listed = [
        (each.path, mail_service.folder_segments(each))
        for each in mail_service.folders(ctx, user_id, account_id, counts=False)
    ]
    known = {tuple(segments) for _, segments in listed}
    filters: list[DraftFilter] = []
    skipped: list[SkippedRule] = []
    for imported in _imported(body, _resolver(listed)):
        name = _short(imported.name)
        if imported.spec is None:
            skipped.append(
                SkippedRule(
                    name=name,
                    code="unsupported" if imported.problem else "no_action",
                    reason=imported.problem or "It does nothing a filter can do.",
                )
            )
            continue
        if len(filters) >= MAX_FILTERS:
            skipped.append(
                SkippedRule(
                    name=name,
                    code="too_many_filters",
                    reason=f"A rule set holds {MAX_FILTERS} filters at most.",
                )
            )
            continue
        try:
            spec = service.checked_spec(imported.spec)
        except Refusal as refusal:
            skipped.append(SkippedRule(name=name, code=refusal.code, reason=refusal.message))
            continue
        missing = [each for each in _moves(spec["action"]) if tuple(each) not in known]
        filters.append(
            DraftFilter(
                name=name,
                enabled=imported.enabled,
                spec=spec,
                left_out=imported.left_out,
                missing_folders=missing,
            )
        )
    return ImportDraft(filters=filters, skipped=skipped)


def import_rule_set(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account_id: int,
    body: ImportRequest,
    *,
    via: Via = "web",
) -> service.RuleSetDetail:
    """``import_draft``'s filters as a new rule set on the account's INBOX, automatic and
    disabled, made at once; ``nothing_to_import`` when none could be read."""
    draft = import_draft(ctx, user_id, account_id, body)
    if not draft.filters:
        msg = "None of these filters can be brought in: there is nothing to import."
        raise Refusal("invalid", "nothing_to_import", msg)
    # Made here rather than by ``add_rule_set`` and ``add_filter``, so that it is all or nothing.
    # Their checks of moves to another account and of marks have nothing to check: no import
    # gives such an action.
    rule_set = RuleSet(
        user_id=user_id,
        account_id=account_id,
        folder=list(INBOX),
        name=body.name,
        trigger="automatic",
        marker="none",
        enabled=False,
    )
    db.add(rule_set)
    db.flush()
    db.add_all(
        Filter(
            rule_set_id=rule_set.id,
            position=position,
            name=each.name,
            enabled=each.enabled,
            spec=each.spec,
        )
        for position, each in enumerate(draft.filters)
    )
    db.commit()
    extra = {"account_id": account_id, "rule_set_id": rule_set.id, "filters": len(draft.filters)}
    logger.info(
        "rule_set_imported",
        extra={"event": "rule_set_imported", "user_id": user_id, "via": via, **extra},
    )
    return service.rule_set_detail(ctx, db, user_id, rule_set.id)
