from __future__ import annotations

import ast
import io
import json
import logging
import sys
from pathlib import Path
from typing import TYPE_CHECKING

import procrastinate
import pytest
from procrastinate.testing import InMemoryConnector

import mailroom
import mailroom_core
from mailroom.observability.logging_config import (
    _EXTRA_LOG_KEYS,
    configure_logging,
    reset_logging_configuration_for_tests,
)

if TYPE_CHECKING:
    from collections.abc import Iterator


@pytest.fixture
def json_logs(monkeypatch: pytest.MonkeyPatch) -> Iterator[io.StringIO]:
    """Mailroom's logging as in production (JSON, from INFO), its handler writing here."""
    stream = io.StringIO()
    monkeypatch.setattr(sys, "stderr", stream)
    monkeypatch.setenv("MAILROOM_LOG_FORMAT", "json")
    monkeypatch.delenv("MAILROOM_LOG_LEVEL", raising=False)
    configure_logging(force=True)
    yield stream
    reset_logging_configuration_for_tests()


def _lines(stream: io.StringIO) -> list[dict[str, object]]:
    return [json.loads(line) for line in stream.getvalue().splitlines() if line.strip()]


def test_core_mail_records_are_json_with_their_fields(json_logs: io.StringIO) -> None:
    """mailroom-core's mail logger goes through Mailroom's handler, not Python's last-resort one
    (which printed the bare message), with the account, folder and mapped code."""
    logging.getLogger("mailroom_core.mail").warning(
        "idle_ended",
        extra={"event": "idle_ended", "account": "acc", "folder": "INBOX", "mapped": "auth_failed"},
    )
    [line] = _lines(json_logs)
    assert (line["logger"], line["level"]) == ("mailroom_core.mail", "WARNING")
    assert (line["event"], line["account"], line["folder"], line["mapped"]) == (
        "idle_ended",
        "acc",
        "INBOX",
        "auth_failed",
    )


def test_core_send_records_go_through_from_info(json_logs: io.StringIO) -> None:
    logging.getLogger("mailroom_core.send").info(
        "smtp_quit_failed", extra={"event": "smtp_quit_failed", "error_type": "OSError"}
    )
    [line] = _lines(json_logs)
    assert (line["logger"], line["event"], line["error_type"]) == (
        "mailroom_core.send",
        "smtp_quit_failed",
        "OSError",
    )


def test_the_filter_engine_stays_quiet_below_warning(json_logs: io.StringIO) -> None:
    logging.getLogger("mailroom_core.filters.account").info("searching")
    logging.getLogger("mailroom_core.filters.account").warning("skipped")
    assert [line["message"] for line in _lines(json_logs)] == ["skipped"]


def _procrastinate_app() -> procrastinate.App:
    """A procrastinate app of its own, in memory, with a job that succeeds and one that fails,
    is retried once, and fails again."""
    app = procrastinate.App(connector=InMemoryConnector())

    @app.task(name="succeeds")
    def succeeds() -> None:
        return None

    @app.task(name="fails", retry=1)
    def fails() -> None:
        msg = "boom"
        raise RuntimeError(msg)

    return app


def _run_jobs(app: procrastinate.App) -> None:
    with app.open():
        app.configure_task("succeeds").defer()
        app.configure_task("fails").defer()
        app.run_worker(wait=False, install_signal_handlers=False)


def _procrastinate_lines(stream: io.StringIO) -> list[tuple[object, object]]:
    return [
        (line["level"], line["message"])
        for line in _lines(stream)
        if str(line["logger"]).startswith("procrastinate")
    ]


def test_procrastinate_keeps_only_retries_and_failures_by_default(
    json_logs: io.StringIO,
) -> None:
    """One line per job deferred, started and succeeded is most of a worker's journal: by default
    only a retry (a WARNING, though procrastinate logs it at INFO) and a failure for good show."""
    _run_jobs(_procrastinate_app())
    lines = _procrastinate_lines(json_logs)
    assert [level for level, _ in lines] == ["WARNING", "ERROR"]
    retry, failure = (str(message) for _, message in lines)
    assert "fails" in retry
    assert "Error, to retry" in retry
    assert "fails" in failure
    assert "Error," in failure
    assert "to retry" not in failure


def test_procrastinate_at_info_logs_every_job_again(
    json_logs: io.StringIO, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MAILROOM_PROCRASTINATE_LOG_LEVEL", "info")
    monkeypatch.setattr(sys, "stderr", json_logs)  # pytest's capture took it back after setup.
    configure_logging(force=True)
    _run_jobs(_procrastinate_app())
    lines = _procrastinate_lines(json_logs)
    messages = [str(message) for _, message in lines]
    assert any("succeeds" in message and "Success" in message for message in messages)
    assert ("WARNING", next(m for m in messages if "Error, to retry" in m)) in lines
    logging.getLogger("mailroom.worker").info("still here")
    assert _lines(json_logs)[-1]["message"] == "still here"


def test_mailroom_keeps_info_while_procrastinate_is_quiet(json_logs: io.StringIO) -> None:
    logging.getLogger("mailroom.worker").info("job_run")
    logging.getLogger("procrastinate.jobs").info("Deferred job")
    assert [line["message"] for line in _lines(json_logs)] == ["job_run"]


def test_an_unknown_procrastinate_level_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MAILROOM_PROCRASTINATE_LOG_LEVEL", "loud")
    with pytest.raises(ValueError, match="MAILROOM_PROCRASTINATE_LOG_LEVEL"):
        configure_logging(force=True)
    reset_logging_configuration_for_tests()


_LOGGERS = {"logger", "_log", "log"}


def _calls(node: ast.AST) -> list[ast.Call]:
    return [each for each in ast.walk(node) if isinstance(each, ast.Call)]


def _is_log_call(call: ast.Call) -> bool:
    of = call.func
    return (
        isinstance(of, ast.Attribute) and isinstance(of.value, ast.Name) and of.value.id in _LOGGERS
    )


def _names(node: ast.expr) -> set[str]:
    """The keys a dict display writes out."""
    if not isinstance(node, ast.Dict):
        return set()
    return {str(key.value) for key in node.keys if isinstance(key, ast.Constant)}


def _fields_in(function: ast.AST) -> set[str]:
    """The ``extra`` fields one function gives its log calls: written in the call, in the dict it
    names (``extra``, or ``logged``, which ``_logged_folder_call`` yields), or as keywords of a
    module's ``_log`` helper."""
    fields: set[str] = set()
    named = {"logged"}
    for call in _calls(function):
        keywords = {keyword.arg: keyword.value for keyword in call.keywords if keyword.arg}
        if _is_log_call(call) and "extra" in keywords:
            given = keywords["extra"]
            fields |= _names(given)
            named |= {each.id for each in ast.walk(given) if isinstance(each, ast.Name)}
        elif (isinstance(call.func, ast.Name) and call.func.id == "_log") or (
            isinstance(call.func, ast.Attribute)
            and call.func.attr == "update"
            and isinstance(call.func.value, ast.Name)
            and call.func.value.id == "logged"
        ):
            fields |= set(keywords)
    for node in ast.walk(function):
        if isinstance(node, ast.AnnAssign):
            targets: list[ast.expr] = [node.target]
        elif isinstance(node, ast.Assign):
            targets = node.targets
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id in named and node.value is not None:
                fields |= _names(node.value)
            elif (
                isinstance(target, ast.Subscript)
                and isinstance(target.value, ast.Name)
                and target.value.id in named
                and isinstance(target.slice, ast.Constant)
            ):
                fields.add(str(target.slice.value))
    return fields


def test_every_logged_field_is_written() -> None:
    """A field that is not in ``_EXTRA_LOG_KEYS`` is dropped without a word: whoever logs a new one
    adds it there, having checked that it holds nothing private."""
    dropped: dict[str, set[str]] = {}
    seen: set[str] = set()
    for package in (mailroom, mailroom_core):
        root = Path(str(package.__file__)).parent
        for path in root.rglob("*.py"):
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                    fields = _fields_in(node)
                    seen |= fields
                    if missing := fields - set(_EXTRA_LOG_KEYS):
                        dropped.setdefault(str(path.relative_to(root)), set()).update(missing)
    assert dropped == {}
    # One of each way to give a field, so that the scan cannot go blind.
    assert {"woken_by", "push_host", "tag_id", "rule_sets_updated", "messages"} <= seen


def test_a_listed_field_is_written_and_any_other_dropped(json_logs: io.StringIO) -> None:
    extra = {"event": "run_queued", "woken_by": 7, "depth": 0}
    logging.getLogger("mailroom.worker").info("run_queued", extra={**extra, "unlisted": "x"})
    [line] = _lines(json_logs)
    assert (line["woken_by"], line["depth"]) == (7, 0)
    assert "unlisted" not in line
