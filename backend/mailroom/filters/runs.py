"""Running a rule set: its enabled filters as the filter engine's filters, the dry run, and the run
history (``app.filter_run``).

A run's ``result`` is the filter engine's folder report (``mailroom_core.filters.FolderReport``)
with each filter's entry carrying the ``filter_id`` it came from and the spec as stored; a dry run
adds ``limited_to_newest``. The engine runs on the users' mailroom-core connections: the API's
``MailPool`` for a dry run, the worker's for a run (``mailroom.worker.runs``).
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final, Literal, cast

from sqlalchemy import delete, func, literal, select, text
from sqlalchemy.dialects.postgresql import insert

from mailroom.accounts.store import AccountNotFound, load_accounts
from mailroom.auth.users import time_zone_of
from mailroom.filters.spec import InvalidSpecError, loaded_filter
from mailroom.filters.transfers import ledger_skip
from mailroom.mail.connections import (
    PASSWORD_MISSING,
    PASSWORD_MISSING_TEXT,
    PasswordMissing,
    unusable,
)
from mailroom.mail.pool import DeadlineExceeded
from mailroom.models import AccountFilterSettings, Filter, FilterMatchDay, FilterRun
from mailroom_core.filters import Account, Folder, MatchTimeoutError, Path, marked_only
from mailroom_core.filters import Filter as EngineFilter
from mailroom_core.mail import MailError

if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session

    from mailroom.context import AppContext
    from mailroom.models import RuleSet
    from mailroom_core.filters import AccountResolver, FolderReport, Marker, ThreadResolver
    from mailroom_core.mail import MailConnections

logger = logging.getLogger(__name__)

type RunCause = Literal["arrival", "mark", "rule_set", "schedule", "user", "agent"]
"""What queued a run (``FilterRun.cause``)."""

DRY_RUN_MAX_MESSAGES: Final = 500
"""A dry run looks at the folder's newest messages only, this many at most."""
DRY_RUN_SECONDS: Final = 30.0
"""A dry run still going after this long is stopped: the pool cuts the user's connections to the
account that are in use (``MailPool.call``'s deadline)."""
RUNS_KEPT: Final = 100
"""Run history kept per rule set and account; older runs are pruned as new ones are recorded."""
MATCH_DAYS: Final = 30
"""A filter's match count covers its real runs of this many days, today (UTC) included; older days
are pruned with the runs."""


def run_filters_on(db: Session, user_id: int, account_id: int) -> bool:
    """Whether the user's Run filters switch is on for ``account_id`` (no row: off)."""
    return bool(
        db.scalar(
            select(AccountFilterSettings.run_filters).where(
                AccountFilterSettings.user_id == user_id,
                AccountFilterSettings.account_id == account_id,
            )
        )
    )


def enabled_filters(db: Session, rule_set_id: int) -> list[Filter]:
    """The rule set's enabled filters, in their order."""
    return list(
        db.scalars(
            select(Filter)
            .where(Filter.rule_set_id == rule_set_id, Filter.enabled)
            .order_by(Filter.position, Filter.id)
        )
    )


def rule_set_folder(
    connections: MailConnections,
    rule_set: RuleSet,
    account_id: int,
    chosen: Sequence[str] | None = None,
) -> Folder:
    """The filter engine's folder the rule set runs on in ``account_id`` (its own, or one of an
    all-accounts rule set's), or ``chosen``, a rule set on chosen folders' folder there, on
    ``connections``: its segments joined with the delimiter the server reports when it runs."""
    folder = list(rule_set.folder if chosen is None else chosen)
    return Folder(Account(connections, account_id), Path(folder))


def engine_filters(
    rule_set: RuleSet,
    folder: Folder,
    filters: Sequence[Filter],
    *,
    threads: ThreadResolver | None = None,
    accounts: AccountResolver | None = None,
) -> list[EngineFilter]:
    """``filters`` as the filter engine runs them on ``folder``: limited to the messages with the
    rule set's marker (the star, or Handled as the account keeps it when it runs), which they
    clear, unless it is ``none``; ``threads``
    and ``accounts`` as for ``loaded_filter``. Raises ``InvalidSpecError`` for a stored spec the
    filter engine no longer loads."""
    loaded = [loaded_filter(row.spec, threads=threads, accounts=accounts) for row in filters]
    if rule_set.marker != "none":
        # One it does not know is a ValueError, never every message.
        [(_folder, loaded)] = marked_only([(folder, loaded)], cast("Marker", rule_set.marker))
    return loaded


def labelled_report(
    report: FolderReport, filters: Sequence[Filter], loaded: Sequence[EngineFilter]
) -> dict[str, Any]:
    """``report`` as a run's ``result``: each filter's entry with its ``filter_id``, the spec as
    stored (the one run may be wrapped, e.g. for a marker), the action's name as ``loaded``
    (what ran) has it, and no NUL character, which ``jsonb`` refuses (a message header may carry
    one).

    The name is set here because the filter engine writes a filter's ``repr`` (``Star()``) when it
    can serialise the filter and its name (``star``) when not: every run names an action the one
    way, whatever the filter it ran."""
    entries = [
        {
            **_without_nul(entry),
            "filter_id": row.id,
            "spec": row.spec,
            "action": _without_nul(str(ran.action)),
        }
        for entry, row, ran in zip(report["filters"], filters, loaded, strict=False)
    ]
    return {**_without_nul(report), "filters": entries}


def _without_nul(value: Any) -> Any:  # noqa: ANN401 -- any JSON value
    if isinstance(value, str):
        return value.replace("\x00", "")
    if isinstance(value, dict):
        return {key: _without_nul(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_without_nul(item) for item in value]
    return value


MATCH_TIMEOUT_MESSAGE: Final = (
    "A filter's regular expression took too long on a message: simplify the pattern."
)
"""A run stopped by the filter engine's ``MatchTimeoutError`` (whose text quotes the pattern)."""


class DryRunBusy(Exception):  # noqa: N818 -- the outcome of a dry run, not a bug
    """Another dry run of the same user is still going."""


@contextmanager
def dry_run_slot(engine: Engine, user_id: int) -> Iterator[None]:
    """Hold the user's one dry run slot for the block: a session advisory lock, on a connection
    of its own and outside any transaction, so it holds across API processes. Raises
    ``DryRunBusy`` while another dry run of theirs holds it."""
    key = {"key": f"mailroom.dry_run:{user_id}"}
    with engine.connect() as connection:
        held = connection.scalar(
            text("select pg_try_advisory_lock(hashtextextended(:key, 0))"), key
        )
        connection.commit()
        if not held:
            raise DryRunBusy
        try:
            yield
        finally:
            connection.execute(text("select pg_advisory_unlock(hashtextextended(:key, 0))"), key)
            connection.commit()


class RunRefused(Exception):  # noqa: N818 -- the outcome of a run, not a bug
    """Why a run did not run, or stopped: ``code`` names the kind, ``message`` words it."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message

    @property
    def error(self) -> str:
        """As a run's ``error`` records it."""
        return f"{self.code}: {self.message}"


def dry_run_result(
    ctx: AppContext,
    user_id: int,
    rule_set: RuleSet,
    filters: Sequence[Filter],
    account_id: int,
    chosen: Sequence[str] | None = None,
) -> dict[str, Any]:
    """The ``result`` of a dry run of ``rule_set``'s ``filters`` in ``account_id``'s folder (for
    a rule set on chosen folders, ``chosen``):
    selected read-only, on the folder's newest ``DRY_RUN_MAX_MESSAGES`` messages, on a connection of
    the API's mail pool for ``DRY_RUN_SECONDS`` at most. Raises ``RunRefused``:
    ``account_not_found``, ``invalid_spec``, ``dry_run_timeout``, ``match_timeout`` (a pattern took
    longer than the filter engine's match timeout), the app's ``secrets_key_missing`` and
    ``password_missing``, mailroom-core's mail error codes, or ``run_failed`` for anything else,
    whose text is neither kept nor logged (it may quote anything, mail included)."""
    try:
        return _dry_run_result(ctx, user_id, rule_set, filters, account_id, chosen)
    except RunRefused:
        raise
    except Exception as exc:
        name = type(exc).__name__
        logger.error("A dry run of rule set %s failed: %s.", rule_set.id, name)
        raise RunRefused("run_failed", name) from None


def _dry_run_result(
    ctx: AppContext,
    user_id: int,
    rule_set: RuleSet,
    filters: Sequence[Filter],
    account_id: int,
    chosen: Sequence[str] | None,
) -> dict[str, Any]:
    store = ctx.store(user_id)
    try:
        refused = unusable(store, ctx.subkey, account_id)
    except AccountNotFound:
        raise RunRefused("account_not_found", "No such account") from None
    if refused is not None:
        raise RunRefused(*refused)
    pool = ctx.mail_pool
    with ctx.session_maker() as db:
        zone = time_zone_of(db, user_id)  # as the runs themselves take it
    try:
        with pool.lease(ctx, user_id, load_accounts(store).revision) as connections:
            folder = rule_set_folder(connections, rule_set, account_id, chosen)
            loaded = engine_filters(rule_set, folder, filters)
            report = pool.call(
                connections,
                user_id,
                [account_id],
                lambda: folder.run(
                    loaded,
                    dry_run=True,
                    newest=DRY_RUN_MAX_MESSAGES,
                    time_zone=zone,
                    skip=partial(_skipped, ctx, user_id, account_id),
                ),
                deadline=DRY_RUN_SECONDS,
            )
    except InvalidSpecError as exc:
        raise RunRefused("invalid_spec", str(exc)) from None
    except DeadlineExceeded:
        msg = "The dry run took too long: try a narrower filter or a smaller folder."
        raise RunRefused("dry_run_timeout", msg) from None
    except MatchTimeoutError:
        raise RunRefused("match_timeout", MATCH_TIMEOUT_MESSAGE) from None
    except MailError as error:
        raise RunRefused(error.code, error.message) from None
    except PasswordMissing:
        raise RunRefused(PASSWORD_MISSING, PASSWORD_MISSING_TEXT) from None
    return {
        **labelled_report(report, filters, loaded),
        "limited_to_newest": report.get("limited_to_newest"),
    }


def _skipped(
    ctx: AppContext, user_id: int, account_id: int, path: str, uid_validity: int
) -> set[int]:
    """A dry run leaves alone what a real run would (``ledger_skip``), on a session of its own:
    it runs on the mail pool's thread."""
    with ctx.session_maker() as db:
        return ledger_skip(db, user_id, account_id, path, uid_validity)


def runs_of(db: Session, rule_set_id: int, limit: int) -> list[FilterRun]:
    """The rule set's newest runs, newest first."""
    return list(
        db.scalars(
            select(FilterRun)
            .where(FilterRun.rule_set_id == rule_set_id)
            .order_by(FilterRun.id.desc())
            .limit(limit)
        )
    )


def _first_counted_day() -> date:
    return datetime.now(UTC).date() - timedelta(days=MATCH_DAYS - 1)


def count_matches(db: Session, result: dict[str, Any]) -> None:
    """Add a real run's matches, each filter's total in ``result`` (``labelled_report``), to its
    count for today; a dry run's are not counted, nor a filter removed meanwhile. The caller
    commits."""
    if result.get("dry_run"):
        return
    today = datetime.now(UTC).date()
    for entry in result.get("filters", []):
        filter_id = entry.get("filter_id")
        matched = entry.get("matched_total", len(entry.get("matched", [])))
        if not isinstance(filter_id, int) or not matched:
            continue
        rows = select(Filter.id, literal(today), literal(matched)).where(Filter.id == filter_id)
        statement = insert(FilterMatchDay).from_select(["filter_id", "day", "count"], rows)
        db.execute(
            statement.on_conflict_do_update(
                index_elements=[FilterMatchDay.filter_id, FilterMatchDay.day],
                set_={"count": FilterMatchDay.count + statement.excluded.count},
            )
        )


def matches_counted(db: Session, filter_ids: Sequence[int]) -> dict[int, int]:
    """The messages each filter acted on in the last ``MATCH_DAYS`` days; none: absent."""
    if not filter_ids:
        return {}
    rows = db.execute(
        select(FilterMatchDay.filter_id, func.sum(FilterMatchDay.count))
        .where(
            FilterMatchDay.filter_id.in_(filter_ids),
            FilterMatchDay.day >= _first_counted_day(),
        )
        .group_by(FilterMatchDay.filter_id)
    )
    return {filter_id: int(total) for filter_id, total in rows}


def prune_runs(
    db: Session,
    rule_set_id: int,
    account_id: int,
    keep: int = RUNS_KEPT,
    *,
    chosen: Sequence[str] | None = None,
) -> None:
    """Forget all but the rule set's newest ``keep`` runs on ``account_id`` (each account of an
    all-accounts rule set keeps its own, each folder of a rule set on chosen folders, ``chosen``,
    its own), a run queued or in progress staying, and its filters' match counts older than
    ``MATCH_DAYS``."""
    place = (
        FilterRun.rule_set_id == rule_set_id,
        FilterRun.account_id == account_id,
        FilterRun.folder.is_(None) if chosen is None else FilterRun.folder == list(chosen),
    )
    newest = select(FilterRun.id).where(*place).order_by(FilterRun.id.desc()).limit(keep)
    db.execute(
        delete(FilterRun).where(
            *place,
            FilterRun.finished_at.is_not(None),
            FilterRun.id.not_in(newest),
        )
    )
    filters = select(Filter.id).where(Filter.rule_set_id == rule_set_id)
    db.execute(
        delete(FilterMatchDay).where(
            FilterMatchDay.filter_id.in_(filters), FilterMatchDay.day < _first_counted_day()
        )
    )
