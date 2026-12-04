"""Catches a route that takes a second database connection while its own session holds one.

In production the request's session (``get_db_session``) holds a pooled connection from its first
statement until its transaction ends, and the app context (``AppContext.store``,
``session_maker``) takes another from the same pool: a route doing both at once needs two, and
a burst of such routes can take the whole pool, each waiting on the others until the pool's
timeout. Under test the request's session is the test's own connection, so ``HeldConnections``
watches the app's engine instead: a checkout while the request's session is in a transaction it
began during the request is one.
"""

from __future__ import annotations

import traceback
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any

from sqlalchemy import event

if TYPE_CHECKING:
    from collections.abc import Iterator

    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session, SessionTransaction

_OUTSIDE: Any = object()


class HeldConnections:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._begun: SessionTransaction | Any | None = _OUTSIDE
        self.found: list[str] = []

    @contextmanager
    def request(self) -> Iterator[Session]:
        """The request's session, watched while the request runs."""
        self._begun = self._db.get_transaction()
        try:
            yield self._db
        finally:
            self._begun = _OUTSIDE

    def _checked_out(self, *_args: object) -> None:
        if self._begun is _OUTSIDE or not self._db.in_transaction():
            return
        if self._db.get_transaction() is self._begun:
            return
        frames = [
            f"{frame.filename.rsplit('/backend/', 1)[-1]}:{frame.lineno} {frame.name}"
            for frame in traceback.extract_stack()
            if "/backend/" in frame.filename and "/site-packages/" not in frame.filename
        ]
        self.found.append(" < ".join(reversed(frames)))

    @contextmanager
    def watching(self, engine: Engine) -> Iterator[None]:
        event.listen(engine, "checkout", self._checked_out)
        try:
            yield
        finally:
            event.remove(engine, "checkout", self._checked_out)
