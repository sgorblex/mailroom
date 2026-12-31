from __future__ import annotations

import json
import logging
import os
import sys
from datetime import UTC, datetime
from typing import Any

from mailroom.database import load_local_environment

_CONFIGURED = False

_EXTRA_LOG_KEYS = (
    # The ``extra`` fields the formatters write; any other is dropped, so that a field of a
    # library's (procrastinate's job arguments) never gets in by itself. Ids, counts, flags and
    # fixed words only: never an address, a subject, a name the user gave, a token or any mail.
    # ``test_every_logged_field_is_written`` fails when a log call gives a field missing here.
    "event",
    "http_method",
    "http_path",
    "http_status_code",
    "duration_ms",
    "task_name",
    "job_id",
    "attempt",
    "queue",
    "user_id",
    "target_user_id",
    "account_id",
    "account_ids",
    "ref_count",
    "changed",
    "groups",
    "failed_groups",
    "codes",
    "outcome",
    "send_id",
    "state",
    "filed",
    "recipient_count",
    "rejected_count",
    "error_type",
    "run_filters",
    "password_changed",
    "rule_set_id",
    "filter_id",
    "run_id",
    "trigger",
    "via",
    "tool",
    "client_id",
    "grant_id",
    "token_id",
    "argument_keys",
    "code",
    "kind",
    "what",
    "reason",
    "device_id",
    "replaced",
    "moved",
    "retry_after",
    "subscriptions_removed",
    "kept",
    "failed",
    "call",
    "cause",
    "woken_by",
    "depth",
    "count",
    "records",
    "accounts",
    "folders",
    "messages",
    "rule_sets",
    "filters",
    "rule_sets_updated",
    "expected",
    "done",
    "remaining",
    "deleted",
    "enabled",
    "folder_id",
    "rebuilt",
    "fetched",
    "removed",
    "flags_changed",
    "more",
    "snooze_id",
    "scheduled_id",
    "tag_id",
    "saved_text_id",
    "view_id",
    "quick_view_id",
    "muted_thread_id",
    "follows",
    "order",
    "signals",
    "provider",
    "new",
    "settings",
    "added",
    "tool_groups",
    "send_ceiling",
    "push_host",
    "cleared",
    "settled",
    "stale",
    "pushed",
    "waiting",
    # mailroom-core's mail and send loggers.
    "account",
    "folder",
    "mapped",
    "error",
    "backoff",
    "smtp_code",
    "aborted",
    "entered_data",
    "subscribe",
)


class RequestIdFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        from mailroom.observability.request_context import request_id_ctx

        current = request_id_ctx.get()
        record.request_id = current if current is not None else "-"
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", "-"),
        }
        for key in _EXTRA_LOG_KEYS:
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


LIBRARY_LOGGERS = {
    "mailroom_core": logging.INFO,
    "mailroom_core.filters": logging.WARNING,
    "httpx": logging.WARNING,
}
"""Libraries whose records go through Mailroom's handler too (not Python's last-resort one, which
prints the bare message), each from at least its level. ``mailroom_core`` covers its mail and send
loggers; the filter engine's own is quieter. httpx logs each request's URL at INFO, and a push
endpoint is a secret: only its warnings. procrastinate's are set apart: see
``ProcrastinateLevelFilter``."""

PROCRASTINATE_LOGGER = "procrastinate"

_PROCRASTINATE_RETRY_ACTIONS = frozenset({"job_error_retry", "job_aborted_retry"})
"""procrastinate logs a job that failed and will be retried at INFO, as it does a success; only a
failure for good is an ERROR."""


class ProcrastinateLevelFilter(logging.Filter):
    """procrastinate's records from ``level`` (``MAILROOM_PROCRASTINATE_LOG_LEVEL``, WARNING unless
    set), its job retries raised to WARNING first.

    Its INFO lines (a job deferred, started, succeeded: one each per job) are most of a worker's
    log and say nothing an operator needs day to day; a retry does, so it is kept and shown as the
    warning it is. procrastinate's logger is left at INFO so that the retries reach this filter.
    """

    def __init__(self, level: int) -> None:
        super().__init__()
        self.level = level

    def filter(self, record: logging.LogRecord) -> bool:
        if (
            record.levelno < logging.WARNING
            and getattr(record, "action", None) in _PROCRASTINATE_RETRY_ACTIONS
        ):
            record.levelno = logging.WARNING
            record.levelname = logging.getLevelName(logging.WARNING)
        return record.levelno >= self.level


_REQUEST_ID_DISPLAY_LEN = 8

_LEVEL_COLORS = {
    "DEBUG": "36",  # cyan
    "INFO": "32",  # green
    "WARNING": "33",  # yellow
    "ERROR": "31",  # red
    "CRITICAL": "31",  # red
}


def _duration_text(duration_ms: object) -> str:
    if isinstance(duration_ms, int | float):
        return f"{duration_ms:.0f}ms"
    return "?ms"


def _short_request_id(request_id: object) -> str:
    if not isinstance(request_id, str) or request_id in ("", "-"):
        return "-"
    return request_id[:_REQUEST_ID_DISPLAY_LEN]


class HumanFormatter(logging.Formatter):
    """One readable line per record, for local development.

    The JSON formatter is the source of truth for every field; this trades completeness for
    scannability. Every line starts with the time, level and a shortened request id; HTTP requests
    and job runs -- almost all of the line volume in dev -- then get a dedicated layout
    (method/path/status or task/attempt), and everything else falls back to the logger name,
    message and ``key=value`` extras.
    """

    def __init__(self, *, use_color: bool = False) -> None:
        super().__init__()
        self._use_color = use_color

    def _level(self, record: logging.LogRecord) -> str:
        text = f"{record.levelname:<7}"
        color = _LEVEL_COLORS.get(record.levelname) if self._use_color else None
        return f"\033[{color}m{text}\033[0m" if color else text

    def format(self, record: logging.LogRecord) -> str:
        timestamp = self.formatTime(record, "%H:%M:%S")
        request_id = _short_request_id(getattr(record, "request_id", "-"))
        prefix = f"{timestamp} {self._level(record)} [{request_id}]"
        event = getattr(record, "event", None)
        if event == "http_request":
            body = self._http_body(record)
        elif event == "job_run" and hasattr(record, "task_name"):
            body = self._job_body(record)
        else:
            body = self._generic_body(record)
        line = f"{prefix} {body}"
        if record.exc_info:
            line = f"{line}\n{self.formatException(record.exc_info)}"
        return line

    def _http_body(self, record: logging.LogRecord) -> str:
        method = getattr(record, "http_method", "?")
        path = getattr(record, "http_path", "?")
        status = getattr(record, "http_status_code", "?")
        duration = _duration_text(getattr(record, "duration_ms", None))
        message = record.getMessage()
        label = "" if message == "request_completed" else f" {message}"
        return f"{method:<6} {path} {status} {duration}{label}"

    def _job_body(self, record: logging.LogRecord) -> str:
        task_name = getattr(record, "task_name", "?")
        attempt = getattr(record, "attempt", "?")
        duration = _duration_text(getattr(record, "duration_ms", None))
        return f"{record.getMessage()} task={task_name} attempt={attempt} {duration}"

    def _generic_body(self, record: logging.LogRecord) -> str:
        extras = " ".join(
            f"{key}={getattr(record, key)}"
            for key in _EXTRA_LOG_KEYS
            if key != "event" and hasattr(record, key)
        )
        suffix = f" {extras}" if extras else ""
        return f"{record.name} {record.getMessage()}{suffix}"


def _default_log_format() -> str:
    raw = os.environ.get("MAILROOM_LOG_FORMAT", "").strip().lower()
    if raw in ("json", "text"):
        return raw
    if os.environ.get("MAILROOM_ENV", "production").strip().lower() == "development":
        return "text"
    return "json"


_LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")


def _level_from_env(variable: str, default: int) -> int:
    raw = os.environ.get(variable, "").strip()
    if not raw:
        return default
    name = raw.upper()
    if name not in _LOG_LEVELS:
        msg = f"{variable} must be one of {', '.join(_LOG_LEVELS)}; got {raw!r}"
        raise ValueError(msg)
    return logging.getLevelNamesMapping()[name]


def _log_level() -> int:
    return _level_from_env("MAILROOM_LOG_LEVEL", logging.INFO)


def _procrastinate_log_level() -> int:
    """``MAILROOM_PROCRASTINATE_LOG_LEVEL`` when set (INFO to see every job again); otherwise
    WARNING, or Mailroom's own level when that is higher."""
    return _level_from_env("MAILROOM_PROCRASTINATE_LOG_LEVEL", max(_log_level(), logging.WARNING))


def _stderr_handler(log_format: str) -> logging.Handler:
    handler = logging.StreamHandler(sys.stderr)
    handler.addFilter(RequestIdFilter())
    if log_format == "json":
        handler.setFormatter(JsonFormatter())
    else:
        use_color = sys.stderr.isatty() and not os.environ.get("NO_COLOR")
        handler.setFormatter(HumanFormatter(use_color=use_color))
    return handler


def configure_logging(*, force: bool = False) -> None:
    global _CONFIGURED  # noqa: PLW0603
    if _CONFIGURED and not force:
        return
    load_local_environment()

    log_format = _default_log_format()

    mailroom_log = logging.getLogger("mailroom")
    mailroom_log.handlers.clear()
    mailroom_log.setLevel(_log_level())

    handler = _stderr_handler(log_format)
    mailroom_log.addHandler(handler)
    mailroom_log.propagate = False
    for name, floor in LIBRARY_LOGGERS.items():
        library_log = logging.getLogger(name)
        library_log.handlers.clear()
        library_log.setLevel(max(_log_level(), floor))
        library_log.addHandler(handler)
        library_log.propagate = False
    procrastinate_level = _procrastinate_log_level()
    procrastinate_handler = _stderr_handler(log_format)
    procrastinate_handler.addFilter(ProcrastinateLevelFilter(procrastinate_level))
    procrastinate_log = logging.getLogger(PROCRASTINATE_LOGGER)
    procrastinate_log.handlers.clear()
    procrastinate_log.setLevel(min(procrastinate_level, logging.INFO))
    procrastinate_log.addHandler(procrastinate_handler)
    procrastinate_log.propagate = False
    _CONFIGURED = True


def reset_logging_configuration_for_tests() -> None:
    global _CONFIGURED  # noqa: PLW0603
    _CONFIGURED = False
    mailroom_log = logging.getLogger("mailroom")
    mailroom_log.handlers.clear()
    mailroom_log.propagate = True
    for name in (*LIBRARY_LOGGERS, PROCRASTINATE_LOGGER):
        library_log = logging.getLogger(name)
        library_log.handlers.clear()
        library_log.propagate = True
