"""A queued run of a rule set, carried out: its enabled filters on its folder, for real, and the
report or the error recorded in its ``app.filter_run`` row.

The rule set is checked again when the run starts: one whose account's Run filters was turned off,
or which was disabled, since it was queued records that as its error and touches no mail. A run
acts on one account, the one its row names: an all-accounts rule set has a run per account, each
failing on its own (a move to a folder that account lacks fails ``mailbox_missing``, nothing being
created). A run whose job is gone (a worker stopped during it) is closed as ``interrupted`` when
the next worker starts (``close_interrupted_runs``). A run whose move copied messages it then
could not remove turns its rule set off (``COPIED_NOT_REMOVED``), so no trigger copies them again,
as does one whose moves to another account left messages in both (``IN_BOTH``). With the mail
client, the index folders whose mail a run changed are then synced, whatever became of the run,
and the new mail waiting for it to be pushed is settled behind those syncs
(``mailroom.push.new_mail``).

Before that, the other automatic rule sets that what it did concerns are woken, and what it did is
kept a short while as the app's own, with its depth (``mailroom.filters.changes``), until a chain
of runs waking one another reaches ``MAX_DEPTH``: the run there wakes none.
"""

from __future__ import annotations

import logging
from contextlib import suppress
from dataclasses import replace
from datetime import UTC, datetime
from email.utils import parseaddr
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import BigInteger, column, func, select, text, update
from sqlalchemy.exc import SQLAlchemyError

from mailroom.accounts.service import move_cap
from mailroom.accounts.store import AccountNotFound, load_accounts, user_store
from mailroom.audit import Entry, write_records_in
from mailroom.auth.users import time_zone_of
from mailroom.config.features import features_from_env
from mailroom.filters.changes import RunDone, stop_chain, wake_failed, wake_in
from mailroom.filters.mute import NEWEST as MUTE_NEWEST
from mailroom.filters.mute import ThreadJoins
from mailroom.filters.runs import (
    MATCH_TIMEOUT_MESSAGE,
    RunRefused,
    count_matches,
    enabled_filters,
    engine_filters,
    labelled_report,
    rule_set_folder,
    run_filters_on,
)
from mailroom.filters.spec import InvalidSpecError
from mailroom.filters.transfers import (
    IN_BOTH,
    IN_BOTH_TEXT,
    RunTargets,
    inbox_folded,
    ledger_copies,
    ledger_skip,
    left_in_both,
    moves_only,
    transfer_records,
)
from mailroom.filters.wake import Cause
from mailroom.mail.connections import (
    PASSWORD_MISSING,
    PASSWORD_MISSING_TEXT,
    PasswordMissing,
    unusable,
)
from mailroom.mail.index import writes as index_writes
from mailroom.models import FilterRun, RuleSet
from mailroom.push import new_mail
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom_core.filters import MatchTimeoutError
from mailroom_core.mail import CopiedNotRemovedError, MailError, subject_sha256

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.models import Filter
    from mailroom.worker.context import Mailboxes
    from mailroom_core.config import TimeZoneName

logger = logging.getLogger(__name__)

MATCHED_KEPT: Final = 200
"""A run's report keeps this many matched messages per filter; ``matched_total`` counts them all
when there were more."""


INTERRUPTED: Final = "interrupted: the worker stopped during the run."
"""The error of a run whose job ended with its worker."""
COPIED_NOT_REMOVED: Final = "copied_not_removed"
"""The error code of a run whose move copied messages but may not have removed them (a server
without MOVE): its rule set is turned off, as a new trigger would copy them again."""
COPIED_NOT_REMOVED_TEXT: Final = (
    "Some messages were copied to the destination but may not have been removed from this "
    "folder, so the rule set was turned off: check both folders before you enable it again."
)


def execute_run(db: Session, run_id: int, mailboxes: Mailboxes) -> None:
    """Start the queued run ``run_id``, run it and record how it went. Commits ``db``; no
    transaction stays open while the mailbox works. A run removed meanwhile (with its rule set or
    account) is left alone. Whatever goes wrong, the run is finished with its error."""
    run = db.get(FilterRun, run_id)
    rule_set = db.get(RuleSet, run.rule_set_id) if run is not None else None
    if run is None or rule_set is None:
        logger.info("Run %s is gone: nothing to do.", run_id, extra={"run_id": run_id})
        db.rollback()
        return
    trigger, user_id, rule_set_id = run.trigger, rule_set.user_id, rule_set.id
    account_id = run.account_id
    chosen = run.folder
    depth, own_folder = run.depth, list(rule_set.folder if chosen is None else chosen)
    started_at = datetime.now(UTC)
    result: dict[str, Any] | None = None
    names: dict[int, str] = {}
    joins: ThreadJoins | None = None
    done = RunDone(rule_set.marker, [])
    try:
        if not run_filters_on(db, user_id, account_id):
            msg = "Run filters is off for this account."
            raise RunRefused("run_filters_off", msg)
        if not rule_set.enabled:
            raise RunRefused("rule_set_disabled", "The rule set is disabled.")
        if chosen is not None and not any(
            each.account_id == account_id and each.folder == chosen for each in rule_set.chosen
        ):
            msg = "The rule set no longer runs on this folder."
            raise RunRefused("folder_not_chosen", msg)
        filters = enabled_filters(db, rule_set_id)
        names = {row.id: row.name for row in filters}
        done.actions = [row.spec.get("action") for row in filters]
        zone = time_zone_of(db, user_id)
        if rule_set.kind == "mute":
            joins = ThreadJoins.of(db, user_id, account_id)
        db.execute(update(FilterRun).where(FilterRun.id == run_id).values(started_at=started_at))
        # Not idle in a transaction while the mailbox works.
        db.commit()
        result, error = _run(
            db, rule_set, account_id, filters, mailboxes, zone, done, joins, chosen
        )
    except RunRefused as refused:
        error = refused.error
    except Exception as exc:
        db.rollback()
        # Its text may quote anything, mail included: neither the record nor the log carries it.
        logger.error("A run of rule set %s failed: %s.", rule_set_id, type(exc).__name__)
        error = f"run_failed: {type(exc).__name__}"
    recorded = _finish(db, run_id, started_at, None if result is None else _stored(result), error)
    if recorded and error is not None and error.startswith(f"{COPIED_NOT_REMOVED}: "):
        _turn_off(db, user_id, rule_set_id, COPIED_NOT_REMOVED, COPIED_NOT_REMOVED_TEXT)
    elif recorded and result is not None and left_in_both(result):
        _turn_off(db, user_id, rule_set_id, IN_BOTH, IN_BOTH_TEXT)
    if recorded and joins is not None:
        _join_threads(db, user_id, joins)
    if recorded and result is not None:
        _count_matches(db, user_id, result)
        _record_run(db, user_id, result, names, account_id, rule_set_id, run_id, error)
    cause = Cause(run_id if recorded else None, rule_set_id, depth)
    _wake(db, user_id, cause, done, account_id, own_folder)
    if features_from_env().mail:
        folders = {(account, inbox_folded(path)) for account, path in done.changed}
        index_writes.resync_in(db, user_id, folders)
        new_mail.after_run(db, user_id)
    outcome = "ok" if error is None else error.split(":", 1)[0]
    logger.info(
        "rule_set_run",
        extra={
            "event": "rule_set_run",
            "user_id": user_id,
            "rule_set_id": rule_set_id,
            "account_id": account_id,
            "run_id": run_id,
            "trigger": trigger,
            "outcome": outcome if recorded else "gone",
        },
    )


def _wake(
    db: Session,
    user_id: int,
    cause: Cause,
    done: RunDone,
    account_id: int,
    folder: Sequence[str],
) -> None:
    """Wake the rule sets that what the run (``cause``) did in ``folder`` of ``account_id`` and
    elsewhere concerns; one at ``MAX_DEPTH`` records that it stopped its chain. Commits ``db``; a
    failure is logged, never fails the run."""
    try:
        changes = done.changes(account_id, folder)
        if not changes:
            return
        if cause.run_id is not None:
            # Deeper meanwhile, when another run asked for it too while it waited.
            depth = db.scalar(select(FilterRun.depth).where(FilterRun.id == cause.run_id))
            cause = replace(cause, depth=max(cause.depth, depth or 0))
        if wake_in(db, user_id, changes, by=cause):
            stop_chain(db, user_id, cause)
        db.commit()
    except Exception as exc:
        # A rollback that fails too leaves nothing to undo.
        with suppress(Exception):
            db.rollback()
        wake_failed(user_id, exc)


def _turn_off(db: Session, user_id: int, rule_set_id: int, code: str, text: str) -> None:
    """Disable the rule set, its ``disabled_reason`` saying why (``code``, ``text``): its run
    copied messages it could not remove. Commits ``db``."""
    db.execute(
        update(RuleSet)
        .where(RuleSet.id == rule_set_id)
        .values(enabled=False, disabled_reason=f"{code}: {text}")
    )
    db.commit()
    logger.warning(
        "rule_set_turned_off",
        extra={
            "event": "rule_set_turned_off",
            "user_id": user_id,
            "rule_set_id": rule_set_id,
            "reason": code,
        },
    )


def _count_matches(db: Session, user_id: int, result: dict[str, Any]) -> None:
    """Add the run's matches to its filters' counts. Commits ``db``; a failure is logged, never
    fails the run."""
    try:
        count_matches(db, result)
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning(
            "match_count_failed",
            extra={"event": "match_count_failed", "user_id": user_id, "error": type(exc).__name__},
        )


def _join_threads(db: Session, user_id: int, joins: ThreadJoins) -> None:
    """Add the messages a mute rule set's run matched to their muted threads. Commits ``db``; a
    failure is logged, never fails the run."""
    try:
        joins.save(db)
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning(
            "thread_join_failed",
            extra={"event": "thread_join_failed", "user_id": user_id, "error": type(exc).__name__},
        )


def _record_run(
    db: Session,
    user_id: int,
    result: dict[str, Any],
    names: dict[int, str],
    account_id: int,
    rule_set_id: int,
    run_id: int,
    error: str | None,
) -> None:
    """The run's audit records; a report this cannot read is logged, never fails the run."""
    try:
        entries = run_records(
            result,
            names,
            account_id=account_id,
            rule_set_id=rule_set_id,
            run_id=run_id,
            error=error,
        )
    except Exception as exc:
        logger.warning(
            "audit_write_failed",
            extra={"event": "audit_write_failed", "user_id": user_id, "error": type(exc).__name__},
        )
        return
    write_records_in(db, user_id, entries)


def run_records(
    result: dict[str, Any],
    names: dict[int, str],
    *,
    account_id: int,
    rule_set_id: int,
    run_id: int,
    error: str | None,
) -> list[Entry]:
    """What a real run did, for the audit trail: one record per message each filter acted on, as
    the report lists them (``MATCHED_KEPT`` a filter), one for those it did not list, and, when
    the run failed partway, one ``run_failed`` record for the filter it failed on (the next one
    after those reported, ``names`` being every filter in order): it may have acted on some
    messages. A move to another account is recorded per message as it went, refusals included,
    and per copy (``transfer_records``), in place of the matched messages when it is the whole
    action. The sender as its bare address and the subject only as its hash, as mailroom-core's
    items carry them; a dry run, nothing."""
    if result.get("dry_run"):
        return []
    folder = "/".join(result.get("folder") or [])
    record = partial(
        Entry, actor="filter", account_id=account_id, rule_set_id=rule_set_id, run_id=run_id
    )
    reports = result.get("filters", [])
    entries: list[Entry] = []
    for report in reports:
        matched = report.get("matched", [])
        filter_id = report.get("filter_id")
        about = {"folder": folder, "filter_id": filter_id, "filter": names.get(filter_id)}
        if "transfers" in report:
            summaries = {message.get("uid"): _message(message) for message in matched}
            entries.extend(
                transfer_records(
                    report,
                    about,
                    summaries,
                    account_id=account_id,
                    rule_set_id=rule_set_id,
                    run_id=run_id,
                )
            )
            if moves_only(report):
                continue
        entry = partial(record, action=str(report.get("action", "")), result="ok")
        entries.extend(entry(detail={**about, **_message(message)}) for message in matched)
        unlisted = report.get("matched_total", len(matched)) - len(matched)
        if unlisted > 0:
            entries.append(entry(detail={**about, "not_listed": unlisted}))
    ordered = list(names.items())
    if error is not None and len(reports) < len(ordered):
        filter_id, name = ordered[len(reports)]
        about = {"folder": folder, "filter_id": filter_id, "filter": name, "error": error}
        entries.append(record(action="run_failed", result="failed", detail=about))
    return entries


def _message(summary: dict[str, Any]) -> dict[str, Any]:
    """A matched message's audit fields: never its subject, only the subject's hash."""
    subject = summary.get("subject")
    sender = parseaddr(str(summary.get("from") or ""))[1]
    fields = {"uid": summary.get("uid"), "from": sender or None, "date": summary.get("date")}
    if isinstance(subject, str):
        fields["subject_sha256"] = subject_sha256(subject)
    return {key: value for key, value in fields.items() if value is not None}


def _finish(
    db: Session,
    run_id: int,
    started_at: datetime,
    result: dict[str, Any] | None,
    error: str | None,
) -> bool:
    """Record the run's end, report and error; whether its row was still there. A report the
    database refuses is dropped, the run then recording why."""
    statement = (
        update(FilterRun)
        .where(FilterRun.id == run_id)
        .values(
            started_at=func.coalesce(FilterRun.started_at, started_at),
            finished_at=datetime.now(UTC),
        )
        .returning(FilterRun.id)
    )
    try:
        recorded = db.scalar(statement.values(result=result, error=error))
        db.commit()
    except SQLAlchemyError as exc:
        db.rollback()
        logger.error("Run %s's report was refused: %s.", run_id, type(exc).__name__)
        recorded = db.scalar(
            statement.values(result=None, error=f"run_failed: {type(exc).__name__}")
        )
        db.commit()
    return recorded is not None


def close_interrupted_runs(db: Session) -> list[int]:
    """Close every unfinished run whose job is neither waiting nor running (its worker stopped
    during it) with the error ``INTERRUPTED``; returns their ids. For the worker's start, after
    ``mailroom.worker.startup.fail_interrupted_jobs``. Commits ``db``."""
    jobs = text(
        f"SELECT (args->>'run_id')::bigint FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE task_name = 'run_rule_set' AND status IN ('todo', 'doing')"
        " AND args ? 'run_id'"
    ).columns(column("run_id", BigInteger))
    now = datetime.now(UTC)
    closed = db.scalars(
        update(FilterRun)
        .where(
            FilterRun.finished_at.is_(None),
            FilterRun.dry_run.is_(False),
            FilterRun.id.not_in(jobs),
        )
        .values(
            started_at=func.coalesce(FilterRun.started_at, now),
            finished_at=now,
            error=INTERRUPTED,
        )
        .returning(FilterRun.id)
    ).all()
    db.commit()
    if closed:
        logger.warning(
            "Closed the runs a stopped worker left unfinished: %s.",
            ", ".join(map(str, closed)),
            extra={"event": "runs_interrupted"},
        )
    return list(closed)


def _run(
    db: Session,
    rule_set: RuleSet,
    account_id: int,
    filters: Sequence[Filter],
    mailboxes: Mailboxes,
    time_zone: TimeZoneName,
    done: RunDone,
    joins: ThreadJoins | None = None,
    chosen: Sequence[str] | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """The run's ``result`` (``_bounded``) and ``error``: the rule set's filters on its folder of
    ``account_id`` (``chosen`` for a rule set on chosen folders), on the user's connections from
    the worker's pool, today being ``time_zone``'s, what it did noted in ``done``; a mute rule
    set's with its ``joins``. The copies a move to another account left in the ledger are not
    matched, and the ones its moves make join it, both on ``db``, which holds no work in between.
    Raises ``RunRefused`` when it cannot start: ``account_not_found`` for an account that is not
    the user's."""
    user_id = rule_set.user_id
    store = user_store(mailboxes.engine, user_id)
    try:
        refused = unusable(store, mailboxes.subkey, account_id)
    except AccountNotFound:
        raise RunRefused("account_not_found", "No such account") from None
    if refused is not None:
        raise RunRefused(*refused)
    loaded_accounts = load_accounts(store)
    with mailboxes.lease(user_id, loaded_accounts.revision) as connections:
        folder = rule_set_folder(connections, rule_set, account_id, chosen)
        targets = RunTargets(
            store,
            mailboxes.subkey,
            connections,
            account_id,
            move_cap(loaded_accounts.settings.limits),
            partial(ledger_copies, db, user_id),
        )
        try:
            threads = None if joins is None else joins.members
            loaded = engine_filters(rule_set, folder, filters, threads=threads, accounts=targets)
        except InvalidSpecError as exc:
            raise RunRefused("invalid_spec", str(exc)) from None
        if joins is not None:
            loaded = joins.watched(loaded)
        report = folder.new_report(dry_run=False)
        done.report = report
        error = None
        try:
            folder.run_into(
                report,
                loaded,
                dry_run=False,
                newest=None if joins is None else MUTE_NEWEST,
                time_zone=time_zone,
                skip=partial(ledger_skip, db, user_id, account_id),
                changed=done.changed,
                moved=done.moved,
            )
        except MatchTimeoutError as exc:
            # Its text quotes the user's pattern: the log names the kind only.
            logger.warning("A run of rule set %s stopped: %s.", rule_set.id, type(exc).__name__)
            error = f"match_timeout: {MATCH_TIMEOUT_MESSAGE}"
        except CopiedNotRemovedError:
            # Its originals may still match: every search skips \Deleted ones, but a server
            # may not have marked them, so the rule set is turned off rather than run again.
            error = f"{COPIED_NOT_REMOVED}: {COPIED_NOT_REMOVED_TEXT}"
        except MailError as exc:
            error = f"{exc.code}: {exc.message}"
        except PasswordMissing:
            error = f"{PASSWORD_MISSING}: {PASSWORD_MISSING_TEXT}"
        except Exception as exc:
            # Not about reaching the mailbox: its text may quote anything, mail included, so
            # neither the record nor the log carries it.
            logger.error("A run of rule set %s failed: %s.", rule_set.id, type(exc).__name__)
            error = f"run_failed: {type(exc).__name__}"
        report["error"] = error
    return _bounded(labelled_report(report, filters, loaded)), error


def _bounded(result: dict[str, Any]) -> dict[str, Any]:
    """``result`` with each filter's ``matched`` cut to ``MATCHED_KEPT``."""
    entries = [_bounded_entry(entry) for entry in result["filters"]]
    return {**result, "filters": entries}


def _bounded_entry(entry: dict[str, Any]) -> dict[str, Any]:
    matched = entry["matched"]
    if len(matched) <= MATCHED_KEPT:
        return entry
    return {**entry, "matched": matched[:MATCHED_KEPT], "matched_total": len(matched)}


def _stored(result: dict[str, Any]) -> dict[str, Any]:
    """``result`` as the run keeps it: each move to another account's ``messages`` and
    ``new_refs`` cut to ``MATCHED_KEPT`` too, ``messages_total`` counting them all (the audit
    trail has each)."""
    entries = [
        {**entry, "transfers": [_stored_transfer(t) for t in entry["transfers"]]}
        if "transfers" in entry
        else entry
        for entry in result["filters"]
    ]
    return {**result, "filters": entries}


def _stored_transfer(transfer: dict[str, Any]) -> dict[str, Any]:
    messages = transfer["messages"]
    if len(messages) <= MATCHED_KEPT and len(transfer["new_refs"]) <= MATCHED_KEPT:
        return transfer
    return {
        **transfer,
        "messages": messages[:MATCHED_KEPT],
        "messages_total": len(messages),
        "new_refs": transfer["new_refs"][:MATCHED_KEPT],
    }
