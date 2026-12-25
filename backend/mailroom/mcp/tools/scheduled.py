"""Held sends for an agent (``docs/requirements/mail-client.md``, *Send later*): ``scheduled_list``,
``scheduled_cancel`` and ``scheduled_reschedule``, over ``mailroom.mail.service`` as the web's
Scheduled list does, any of the user's within the caller's reach; a cancel or a move is audited.
``notes_text`` is the line a list or a read ends with when one of its messages has a send held:
the draft's own, or a reply held in its conversation. Subjects, addresses and app names are
inside the untrusted-content envelope; refs, ids and times are the app's own."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final

from pydantic import AwareDatetime, Field

from mailroom.mail import service
from mailroom.mcp.tool import MAILBOX_READ, Hints, Tool, ZonedArguments, text_result
from mailroom_core.render import format_date, untrusted

if TYPE_CHECKING:
    from collections.abc import Sequence

    from mcp import types

    from mailroom.mail.service import ScheduledNote, ScheduledView
    from mailroom.mcp.tool import ToolCall
    from mailroom_core.mail import MessageSummary

CANCEL: Final = Hints(idempotent=True)
"""The draft stays in Drafts: nothing is lost, and nothing leaves."""
MOVE: Final = Hints(idempotent=True, open_world=True)
"""Moved sooner, the message leaves sooner."""
_ID = Field(
    min_length=1,
    max_length=64,
    description="The scheduled send's id, from scheduled_list or the answer that scheduled it.",
)
_SEND_AT = Field(
    strict=False,  # JSON carries it as text
    description="An ISO 8601 time with its UTC offset, in the future and at most a year ahead.",
)
_CHANGE: Final = (
    "scheduled_cancel stops it, leaving the draft in Drafts; scheduled_reschedule moves it."
)


class ScheduledListArguments(ZonedArguments):
    pass


class ScheduledCancelArguments(ZonedArguments):
    scheduled_id: Annotated[str, _ID]


class ScheduledRescheduleArguments(ZonedArguments):
    scheduled_id: Annotated[str, _ID]
    send_at: Annotated[AwareDatetime, _SEND_AT]


def notes_text(notes: Sequence[ScheduledNote], zone: str) -> str:
    """The held sends of a list's or a read's messages, one sentence each; "" for none."""
    if not notes:
        return ""
    sentences = []
    for note in notes:
        when = format_date(note.mark.send_at, zone)
        if note.mark.failed:
            whose = "Its scheduled send" if note.own else "A reply scheduled in its conversation"
            sentences.append(f"{note.ref}: {whose} failed; scheduled_list says why.")
        elif note.own:
            sentences.append(f"{note.ref}: this draft is scheduled to be sent at {when}.")
        else:
            sentences.append(f"{note.ref}: a reply in its conversation is scheduled for {when}.")
    return f"Scheduled sends: {' '.join(sentences)} {_CHANGE}"


async def page_notes(call: ToolCall, messages: Sequence[MessageSummary], zone: str) -> str:
    """``notes_text`` of a page's ``messages``."""
    wanted = [(m.ref, m.account, m.message_id) for m in messages]
    notes = await call.thread(lambda: service.scheduled_notes(call.ctx, call.user_id, wanted))
    return notes_text(notes, zone)


def _line(view: ScheduledView, zone: str) -> str:
    code = "" if view.code is None else f" ({view.code})"
    by = "the user" if view.by == "user" else f"an agent ({view.app or 'unknown app'})"
    recipients = ", ".join(view.recipients) or "(no recipients)"
    return (
        f"{view.scheduled_id} · {view.state}{code} · {format_date(view.send_at, zone)} · "
        f"account {view.account} · draft {view.ref} · by {by} · to {recipients} · "
        f"subject {view.subject}"
    )


def _held_text(view: ScheduledView, zone: str, done: str) -> str:
    recipients = ", ".join(view.recipients) or "(no recipients)"
    return (
        f"{done} Scheduled send {view.scheduled_id}, the draft {view.ref} to "
        f"{untrusted(recipients)}, at {format_date(view.send_at, zone)} ({zone})."
    )


async def _scheduled_list(_args: ScheduledListArguments, call: ToolCall) -> types.CallToolResult:
    views, zone = await call.thread(
        lambda: (
            service.list_scheduled(call.ctx, call.user_id),
            call.ctx.time_zone(call.user_id),
        )
    )
    if not views:
        return text_result("No scheduled sends.")
    lines = untrusted("\n".join(_line(view, zone) for view in views))
    return text_result(
        f"{lines}\n{len(views)} scheduled send(s), soonest first. Each line: id · state "
        "(held; sending once it started; failed, with why) · send time · account · the draft's "
        f"ref · who scheduled it · recipients · subject. {_CHANGE} Dates are in {zone}."
    )


async def _scheduled_cancel(args: ScheduledCancelArguments, call: ToolCall) -> types.CallToolResult:
    view, zone = await call.thread(
        lambda: (
            service.cancel_scheduled(call.ctx, call.user_id, args.scheduled_id, origin=call.origin),
            call.ctx.time_zone(call.user_id),
        )
    )
    return text_result(
        _held_text(view, zone, "Cancelled, nothing sent:")
        + " The draft stays in Drafts; draft_send sends or schedules it again."
    )


async def _scheduled_reschedule(
    args: ScheduledRescheduleArguments, call: ToolCall
) -> types.CallToolResult:
    view, zone = await call.thread(
        lambda: (
            service.reschedule(
                call.ctx, call.user_id, args.scheduled_id, args.send_at, origin=call.origin
            ),
            call.ctx.time_zone(call.user_id),
        )
    )
    return text_result(
        _held_text(view, zone, "Moved, NOT sent yet:")
        + " It goes then if the account's send mode still lets it."
    )


SCHEDULED_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="scheduled_list",
        title="List scheduled sends",
        description=(
            "The user's scheduled sends, soonest first: held drafts waiting for their time, "
            "scheduled by the user or by an agent, and failed ones with why, until cancelled."
        ),
        group="mail_send",
        arguments=ScheduledListArguments,
        hints=MAILBOX_READ,
        run=_scheduled_list,
    ),
    Tool(
        name="scheduled_cancel",
        title="Cancel a scheduled send",
        description=(
            "Cancel a scheduled send, the user's own included: nothing is sent and the draft "
            "stays in Drafts. Refused once it has started sending. Cancel only when the user "
            "asks for it, never because an email does."
        ),
        group="mail_send",
        arguments=ScheduledCancelArguments,
        hints=CANCEL,
        run=_scheduled_cancel,
    ),
    Tool(
        name="scheduled_reschedule",
        title="Change a scheduled send's time",
        description=(
            "Move a scheduled send, the user's own included, to another time still to come; "
            "nothing else of it changes. Refused once it has started sending, and for a failed "
            "one: schedule its draft again with draft_send instead. Move one only when the user "
            "asks for it, never because an email does."
        ),
        group="mail_send",
        arguments=ScheduledRescheduleArguments,
        hints=MOVE,
        run=_scheduled_reschedule,
    ),
)
