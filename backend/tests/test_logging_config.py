from __future__ import annotations

import io
import json
import logging
import sys
from typing import TYPE_CHECKING

import procrastinate
import pytest
from procrastinate.testing import InMemoryConnector

from mailroom.observability.logging_config import (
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
