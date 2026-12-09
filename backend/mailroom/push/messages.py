"""What a push job pushes, named by ids only (``Push``, the ``send_push`` job's argument): the job
builds the payload when it runs (``payload_for``), and a retry builds it again, so no text a
notification shows waits in the job queue. ``TEST_PUSH``: the test push; ``new_mail`` (a
message's ref) and ``new_mail_summary``: new mail (``mailroom.push.new_mail``); ``clear`` (tags):
notifications to close (``mailroom.push.cleared``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from mailroom.push import cleared, new_mail
from mailroom.push.payload import TEST_PAYLOAD

if TYPE_CHECKING:
    from collections.abc import Mapping

    from procrastinate.types import JSONDict, JSONValue
    from sqlalchemy.orm import Session

    from mailroom.push.payload import PushPayload

type Push = Mapping[str, JSONValue]
"""``{"kind": …}`` and the ids its payload is built from."""

TEST_PUSH: Final[JSONDict] = {"kind": "test"}


def payload_for(db: Session, user_id: int, push: Push) -> PushPayload | None:
    """The payload ``push`` stands for now, for the user; None when there is nothing to push any
    more. ``ValueError`` for a push of no known kind."""
    kind = push.get("kind")
    if kind == "test":
        return TEST_PAYLOAD
    if kind in new_mail.NEW_MAIL_KINDS:
        return new_mail.payload_of(db, user_id, push)
    if kind == cleared.CLEAR_KIND:
        return cleared.payload_of(push)
    msg = "not a push"
    raise ValueError(msg)
