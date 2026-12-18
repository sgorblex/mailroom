"""``audit_list``: the user's audit trail, read-only (``mailroom.audit.listing``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, Literal

from pydantic import Field

from mailroom.audit import listing
from mailroom.mcp.envelope import untrusted
from mailroom.mcp.tool import READ, AccountId, Arguments, JsonObject, Tool
from mailroom_core.config import MAX_SAFE_INTEGER

if TYPE_CHECKING:
    from mailroom.audit.listing import ListedRecord
    from mailroom.mcp.tool import ToolCall

_FROM_MAIL: Final = ("from", "to", "cc", "bcc", "message_id", "rejected")
"""A record's fields that come from mail written by others (a file's name may too)."""


class AuditListArguments(Arguments):
    cursor: str | None = Field(
        default=None, max_length=20, description="next_cursor from the previous page."
    )
    limit: int = Field(
        default=listing.PAGE_SIZE, ge=1, le=listing.MAX_PAGE_SIZE, description="Records a page."
    )
    account_id: AccountId | None = None
    action: str | None = Field(
        default=None,
        min_length=1,
        max_length=200,
        description=(
            "move, move_to_account, archive, junk, trash, flag, tag, draft_save, draft_remove, "
            "send, folder_create, folder_rename, folder_delete, mark_folder_read, bulk_flag, "
            "bulk_tag, bulk_move, bulk_trash, mute, unmute, snooze, wake, vacation_reply, or a "
            "filter's."
        ),
    )
    actor: Literal["user", "agent", "filter"] | None = Field(
        default=None,
        description="user (the web), agent (an app or API token) or filter (a rule set's run).",
    )
    result: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description='"ok", an error code, or "failed" for every result but ok, refusals included.',
    )
    client_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=2048,
        pattern=listing.CLIENT_PATTERN,
        description="One app, by a record's client_id, every time the user connected it.",
    )
    grant_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=2048,
        pattern=listing.CLIENT_PATTERN,
        description="One connection of an app, by a record's grant_id.",
    )
    token_id: int | None = Field(
        default=None,
        ge=1,
        le=MAX_SAFE_INTEGER,
        description="One personal API token, by a record's token_id.",
    )


def _record(record: ListedRecord) -> JsonObject:
    out = record.model_dump(mode="json")
    detail: dict[str, Any] = out["detail"]
    for key in _FROM_MAIL:
        value = detail.get(key)
        if isinstance(value, list):
            detail[key] = [untrusted(str(item)) for item in value]
        elif value:
            detail[key] = untrusted(str(value))
    for file in detail.get("files") or ():
        file["name"] = untrusted(str(file["name"]))
    return out


async def _audit_list(args: AuditListArguments, call: ToolCall) -> JsonObject:
    page = await call.db(
        lambda db: listing.records(
            db,
            call.user_id,
            reach=call.ctx.reach,
            cursor=args.cursor,
            limit=args.limit,
            account=args.account_id,
            action=args.action,
            actor=args.actor,
            result=args.result,
            client_id=args.client_id,
            grant_id=args.grant_id,
            token_id=args.token_id,
        )
    )
    listed = [_record(record) for record in page.records]
    return {"records": listed, "next_cursor": page.next_cursor}


AUDIT_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="audit_list",
        title="List the audit trail",
        description=(
            "What was done to the user's mail, newest first: each message a move, trash, flag, "
            "draft, send or filter run acted on or tried to, and each folder created, renamed "
            "or deleted; who acted (the user, an agent and its app, or a rule set) and the "
            "result. Subjects only as a hash. Addresses come from mail, and files are named by the "
            "agents that gave them, in untrusted_email tags. Continue with next_cursor."
        ),
        group="audit_read",
        arguments=AuditListArguments,
        hints=READ,
        run=_audit_list,
    ),
)
