"""Snoozed messages for an agent (``docs/requirements/mail-client.md``, *Snooze*): ``snoozed_list``
and ``snoozed_wake``, over ``mailroom.mail.service`` as the web's Snoozed list, any of the user's
within the caller's reach. Senders, subjects and folder names are inside the untrusted-content
envelope; ids, times and codes are the app's own."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final

from pydantic import Field

from mailroom.mail import service
from mailroom.mcp.tool import READ, Arguments, Tool, ZonedArguments, text_result
from mailroom.mcp.tools.mail_organize import ORGANIZE_IDEMPOTENT
from mailroom_core.render import clean_header, format_date, untrusted

if TYPE_CHECKING:
    from mcp import types

    from mailroom.mail.service import SnoozeView
    from mailroom.mcp.tool import ToolCall


class SnoozedListArguments(ZonedArguments):
    pass


class SnoozedWakeArguments(Arguments):
    snooze_id: Annotated[str, Field(min_length=1, max_length=64)] = Field(
        description="The snooze's id, from snoozed_list."
    )


def _line(view: SnoozeView, zone: str) -> str:
    failed = "" if view.code is None else f" (last try failed: {view.code})"
    return (
        f"{view.snooze_id} · back {format_date(view.until, zone)}{failed} · "
        f"account {view.account} · to {clean_header(view.folder)} · "
        f"from {clean_header(view.sender or '(no sender)')} · subject {clean_header(view.subject)}"
    )


async def _snoozed_list(_args: SnoozedListArguments, call: ToolCall) -> types.CallToolResult:
    views, zone = await call.thread(
        lambda: (
            service.list_snoozes(call.ctx, call.user_id),
            call.ctx.time_zone(call.user_id),
        )
    )
    if not views:
        return text_result("No snoozed messages.")
    lines = untrusted("\n".join(_line(view, zone) for view in views))
    return text_result(
        f"{lines}\n{len(views)} snoozed message(s), soonest back first. Each line: id · when it "
        "comes back · account · the folder it goes back to · sender · subject. snoozed_wake "
        f"brings one back now. Dates are in {zone}."
    )


async def _snoozed_wake(args: SnoozedWakeArguments, call: ToolCall) -> types.CallToolResult:
    view = await call.thread(
        lambda: service.wake_now(call.ctx, call.user_id, args.snooze_id, origin=call.origin)
    )
    return text_result(
        f"Snooze {view.snooze_id} ends now: the message is back shortly, marked unread, in "
        f"{untrusted(clean_header(view.folder))} of account {view.account} (INBOX "
        "if that folder is gone). List it for the message's ref; if snoozed_list still has it, its "
        "line says why."
    )


SNOOZED_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="snoozed_list",
        title="List snoozed messages",
        description=(
            "The user's snoozed messages, soonest back first, snoozed by the user or by an agent: "
            "when each comes back and to which folder."
        ),
        group="mail_organize",
        arguments=SnoozedListArguments,
        hints=READ,
        run=_snoozed_list,
    ),
    Tool(
        name="snoozed_wake",
        title="Bring a snoozed message back",
        description=(
            "Bring a snoozed message back now, before its time: it returns to its folder (INBOX if "
            "that is gone) marked unread. To change the time instead, bring it back and snooze it "
            "again."
        ),
        group="mail_organize",
        arguments=SnoozedWakeArguments,
        hints=ORGANIZE_IDEMPOTENT,
        run=_snoozed_wake,
    ),
)
