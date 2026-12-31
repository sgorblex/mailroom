"""Reading mail: list, search, read, thread and attachment, over ``mailroom.mail.service`` (never
over mailroom-core directly). The behaviour and the text are mailroom-mcp's ``list``, ``search``,
``read``, ``thread`` and ``attachment`` (mailroom-core's ``mail.text``): one line per message,
every mail-derived string inside the untrusted-content envelope. Nothing here changes a mailbox,
``\\Seen`` included.

A mail refusal's message is mailroom-core's fixed one, never the server's words.
"""

from __future__ import annotations

import base64
from dataclasses import replace
from datetime import date
from typing import TYPE_CHECKING, Annotated, Any, Final

from mcp import types
from pydantic import AfterValidator, AnyUrl, Field, StrictBool

from mailroom.errors import Refusal
from mailroom.mail import service, tags
from mailroom.mail.index.answering import answering_drafts
from mailroom.mail.returned_receipts import returned
from mailroom.mail.search_syntax import ParsedSearch, SearchSyntaxError, combined, parse_search
from mailroom.mcp.tool import (
    MAILBOX_READ,
    AccountId,
    Arguments,
    Tool,
    ZonedArguments,
    content_result,
    text_result,
)
from mailroom.mcp.tools.scheduled import notes_text, page_notes
from mailroom_core.mail import (
    ATTACHMENT_FILE_NOTE,
    DISPLAYED_IMAGES,
    MAX_LISTED_FOLDERS,
    ToolNames,
    attachment_label,
    attachment_text,
    empty_folder_text,
    format_ref,
    is_text_type,
    page_text,
    parse_ref,
    read_text,
    thread_text,
)
from mailroom_core.render import (
    clean_header,
    default_marker,
    format_date,
    untrusted,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.mail.index.answering import AnsweringDraft
    from mailroom.mail.returned_receipts import Returned
    from mailroom.mail.service import ReceiptAnswer
    from mailroom.mcp.tool import ToolCall
    from mailroom_core.mail import Draft, MessageView, SearchQuery
    from mailroom_core.store import SendState

TOOL_NAMES: Final = ToolNames(
    read="message_read", thread="thread_read", attachment="attachment_read"
)
"""The tools mailroom-core's hints point to, as this server names them."""
NO_ACCOUNT: Final = "No mail account yet: the user adds one in Mailroom (Accounts)."

_ACCOUNT_ID = Field(
    description="An account id, from accounts_list (optional with a single account).",
)
Limit = Annotated[int, Field(ge=1, le=50, description="Messages per page (default 20, max 50).")]
Cursor = Annotated[
    str,
    Field(
        min_length=1,
        max_length=service.MAX_CURSOR,
        description="`next_cursor` from the previous page, to continue.",
    ),
]
SearchCursor = Annotated[
    str,
    Field(
        min_length=1,
        max_length=service.MAX_SEARCH_CURSOR,
        description="`next_cursor` from the previous page of the same search, to continue.",
    ),
]
RefText = Annotated[str, Field(min_length=1, max_length=service.MAX_REF_LENGTH)]
"""A message ref as every mail tool takes one (``mail_organize`` too)."""
Ref = Annotated[
    RefText, Field(description="Message ref from messages_list, messages_search or thread_read.")
]
Criterion = Annotated[str, Field(min_length=1, max_length=service.MAX_TERM)]
Line = Annotated[str, Field(min_length=1, max_length=service.MAX_LINE)]
FolderPath = Annotated[str, Field(min_length=1, max_length=service.MAX_FOLDER)]
SUBFOLDERS: Final = (
    "Also its subfolders, at any depth, merged newest first (not the Sent, Drafts, All Mail, "
    f"Archive, Junk or Trash ones); at most {MAX_LISTED_FOLDERS} folders. Each line then names "
    "its folder."
)


def _calendar_date(text: str) -> str:
    """A real calendar date: ``2026-02-30`` is refused rather than rolled over."""
    try:
        date.fromisoformat(text)
    except ValueError:
        message = "not a calendar date"
        raise ValueError(message) from None
    return text


IsoDate = Annotated[
    str,
    Field(pattern=r"^\d{4}-\d{2}-\d{2}$", description="YYYY-MM-DD."),
    AfterValidator(_calendar_date),
]


class MessagesListArguments(ZonedArguments):
    account_id: Annotated[AccountId, _ACCOUNT_ID] | None = None
    folder: FolderPath = Field(
        default="INBOX",
        description="Folder path, as folders_list gives it in `path` (default INBOX).",
    )
    subfolders: StrictBool = Field(default=False, description=SUBFOLDERS)
    limit: Limit = 20
    cursor: Cursor | None = None


class SearchArguments(Arguments):
    """Where a search looks and its criteria."""

    account_id: Annotated[AccountId, _ACCOUNT_ID] | service.AllAccounts | None = Field(
        default=None,
        description='An account id, or "*" for every account (optional with a single account).',
    )
    folder: FolderPath = Field(
        default="INBOX",
        description='Folder path as folders_list gives it, or "*" for all folders (default INBOX).',
    )
    sender: Criterion | None = Field(
        default=None, alias="from", description="Sender address or name contains this."
    )
    to: Criterion | None = Field(
        default=None, description="Recipient address or name contains this."
    )
    subject: Criterion | None = None
    text: Criterion | None = Field(default=None, description="Headers or body contain this.")
    since: IsoDate | None = Field(default=None, description="On or after this date, YYYY-MM-DD.")
    before: IsoDate | None = Field(default=None, description="Before this date, YYYY-MM-DD.")
    unread: StrictBool | None = None
    flagged: StrictBool | None = None
    has_attachment: StrictBool | None = Field(
        default=None,
        description=(
            "Messages with an attachment: Gmail's has:attachment on Gmail, elsewhere "
            "approximate (sent as multipart/mixed)."
        ),
    )
    gmail_query: Criterion | None = Field(
        default=None, description="Gmail search syntax (X-GM-RAW), Gmail accounts only."
    )
    query: Line | None = Field(
        default=None,
        description=(
            "Mailroom's search syntax, ANDed with the other arguments: from: to: subject: "
            "is:unread is:read is:flagged is:handled has:attachment tag:<name, as tags_list "
            "gives it> after:YYYY-MM-DD (on or after) before:YYYY-MM-DD in:<folder path> "
            "account:<id or name>, double quotes "
            'around a value with spaces (from:"Ada Lovelace"); other words search the headers '
            "and body. Terms side by side all match; OR (capitals) between terms or groups, "
            "either does; -term or -(group) negates; parentheses group. As in Gmail, - binds "
            "tightest, then OR, then terms side by side: a b OR c is a AND (b OR c), so "
            "from:ada subject:invoice OR has:attachment -is:read is from Ada, either of the "
            "two, not read. in: and account: only outside groups, OR operands and -. A "
            "criterion given both here and as an argument must agree."
        ),
    )
    subfolders: StrictBool = Field(default=False, description=f'{SUBFOLDERS} Not with folder "*".')


class MessagesSearchArguments(SearchArguments, ZonedArguments):
    limit: Limit = 20
    cursor: SearchCursor | None = None


class MessageReadArguments(ZonedArguments):
    ref: Ref
    offset: int = Field(
        default=0,
        ge=0,
        le=100_000_000,
        description="Continue a long body from this offset (given at the end of the last call).",
    )
    include_quoted: StrictBool = Field(
        default=False, description="Include quoted replies and signatures."
    )
    raw_headers: StrictBool = Field(
        default=False, description="Also show every header as received."
    )
    html: StrictBool = Field(
        default=False,
        description=(
            "Show the body as HTML instead of text, whole (quotes and signature included) and "
            "sanitised: no scripts, style sheets, forms or images from the web, the message's own "
            "images as cid: references. For changing part of a formatted draft: its `html`. Much "
            "longer than the text."
        ),
    )


class ThreadReadArguments(ZonedArguments):
    ref: Annotated[Ref, Field(description="Ref of any message in the conversation.")]
    limit: int = Field(
        default=30,
        ge=1,
        le=50,
        description="Most messages to show, newest first (default 30, max 50).",
    )


class AttachmentReadArguments(Arguments):
    ref: Ref
    part: str = Field(
        pattern=r"^\d+(\.\d+)*$",
        max_length=64,
        description='Attachment part number from message_read, like "2" or "1.2".',
    )


def _dated(text: str, zone: str, notes: str = "") -> types.CallToolResult:
    """``text`` with ``notes`` (``scheduled.notes_text``) and the line that says which zone its
    dates are in."""
    noted = f"\n{notes}" if notes else ""
    return text_result(f"{text}{noted}\nDates are in {zone}.")


async def named_account(account_id: int | None, call: ToolCall) -> int:
    """``account_id``, or the user's only account when none is given."""
    return account_id if account_id is not None else await _only_account(call, every=False)


async def _only_account(call: ToolCall, *, every: bool) -> int:
    """The user's only account; refused when they have none or several."""
    ids = await call.thread(lambda: list(service.account_ids(call.ctx, call.user_id)))
    if len(ids) == 1:
        return ids[0]
    if not ids:
        raise Refusal("not_found", "not_found", NO_ACCOUNT, coded=True)
    options = ", ".join(str(account_id) for account_id in ids)
    star = ' (or "*" for every account)' if every else ""
    message = f"Name an account{star}, by its id from accounts_list: {options}."
    raise Refusal("invalid", "invalid_argument", message)


def _tag_names(call: ToolCall, held: bool) -> dict[str, str]:
    """The user's tags' names by keyword, as the texts name them, read only when a message
    ``held`` one; none when unreadable."""
    return tags.names_by_keyword(tags.read_tags(call.ctx, call.user_id)) if held else {}


async def _messages_list(args: MessagesListArguments, call: ToolCall) -> types.CallToolResult:
    account = await named_account(args.account_id, call)
    page, zone = await call.thread(
        lambda: (
            service.list_messages(
                call.ctx,
                call.user_id,
                account,
                args.folder,
                limit=args.limit,
                cursor=args.cursor,
                subfolders=args.subfolders,
                via="mcp",
            ),
            call.ctx.time_zone(call.user_id),
        )
    )
    names = await call.thread(lambda: _tag_names(call, page.holds_tags))
    empty = empty_folder_text(args.folder, subfolders=args.subfolders)
    text = page_text(page, empty, zone, tools=TOOL_NAMES, folders=args.subfolders, tag_names=names)
    return _dated(text, zone, await page_notes(call, page.messages, zone))


_DISAGREE: Final = "The query and the other arguments give one criterion different values."


def _searched(args: SearchArguments) -> ParsedSearch:
    """The arguments' criteria and folder with ``query``'s; refused when they disagree or the
    query does not parse."""
    given = ParsedSearch(
        sender=args.sender,
        to=args.to,
        subject=args.subject,
        text=args.text,
        since=None if args.since is None else date.fromisoformat(args.since),
        before=None if args.before is None else date.fromisoformat(args.before),
        unread=args.unread,
        flagged=args.flagged,
        has_attachment=args.has_attachment or None,
        folder=args.folder if "folder" in args.model_fields_set else None,
    )
    if args.query is None:
        return given
    try:
        return combined(given, parse_search(args.query), _DISAGREE)
    except SearchSyntaxError as error:
        raise error.refusal(coded_text=True) from None


async def _searched_account(
    args: SearchArguments, written: str | None, call: ToolCall
) -> int | service.AllAccounts:
    """``account_id``, or the query's ``account:``, which must name the same one when both are
    given; else the user's only account."""
    if written is None:
        if args.account_id is not None:
            return args.account_id
        return await _only_account(call, every=True)
    named = await call.thread(lambda: service.account_by_name(call.ctx, call.user_id, written))
    if args.account_id is not None and args.account_id != named:
        raise Refusal("invalid", "invalid_argument", _DISAGREE)
    return named


async def searched_scope(
    args: SearchArguments, call: ToolCall
) -> tuple[int | service.AllAccounts, str, SearchQuery]:
    """The account, folder and criteria ``args`` name; refused when they disagree, or name an
    account or a tag that is not the user's."""
    searched = _searched(args)
    account = await _searched_account(args, searched.account, call)
    query = searched.query(args.gmail_query)
    if tags.names_in(query):
        await call.db(lambda db: tags.check_named(db, call.user_id, query))
    return account, searched.folder or args.folder, query


async def _messages_search(args: MessagesSearchArguments, call: ToolCall) -> types.CallToolResult:
    account, folder, query = await searched_scope(args, call)
    page, zone = await call.thread(
        lambda: (
            service.search(
                call.ctx,
                call.user_id,
                account,
                folder,
                query,
                limit=args.limit,
                cursor=args.cursor,
                subfolders=args.subfolders,
                via="mcp",
            ),
            call.ctx.time_zone(call.user_id),
        )
    )
    names = await call.thread(lambda: _tag_names(call, page.holds_tags))
    text = page_text(
        page,
        "No matching messages.",
        zone,
        tools=TOOL_NAMES,
        folders=args.subfolders,
        tag_names=names,
    )
    return _dated(text, zone, await page_notes(call, page.messages, zone))


def _receipt_note(
    view: MessageView, answer: ReceiptAnswer | None, state: SendState | None, zone: str
) -> str:
    """What the read says of the receipt ``view`` asks for and the user's ``answer``, "" when it
    asks for none, with the ``state`` of a receipt sent from here. Never an invitation to send
    one."""
    request = view.receipt
    if request is None:
        return ""
    if answer is None and state not in (None, "failed"):
        return (
            "\nIts sender asked for a read receipt. One may have been sent: its delivery is not "
            "confirmed. Do not send it again."
        )
    if answer is None:
        return (
            "\nIts sender asks for a read receipt, which would go "
            f"{untrusted(f'to {request.to}')}. None was sent, and none is unless the user says "
            "to send it for this message."
        )
    when = "" if answer.at is None else f" on {format_date(answer.at, zone)}"
    said = {
        "sent": f"a read receipt, sent{when}",
        "declined": f"a read receipt, which the user declined{when}",
        "unknown": "a read receipt, and the user answered already",
    }
    return f"\nIts sender asked for {said[answer.answer]}."


def _returned_note(back: Sequence[Returned] | None, zone: str) -> str:
    """What the read of the user's own message says of the read receipts it asked for."""
    if back is None:
        return ""
    if not back:
        return "\nIt asks for a read receipt; none came back so far."
    lines = "; ".join(
        f"{receipt.sender} {'opened' if receipt.opened else 'deleted'} it, "
        f"{format_date(receipt.received, zone)}"
        for receipt in back
    )
    return (
        "\nIt asks for a read receipt. Those that came back, each its sender's word and no proof: "
        f"{untrusted(lines)}"
    )


_FORMATTED_DRAFT: Final = (
    "\nThis draft is formatted, which its text does not show. To change its body and keep the "
    "formatting, read it with html true first."
)
_DRAFT_UNREAD: Final = (
    "\nWhat this draft answers, and what an update would lose of it, could not be read: read it "
    "again before changing it."
)
_GIVEN_BACK: Final = (
    "\nThis is the draft's HTML. To change part of it, update the draft with `edits`: the piece "
    "exactly as it is here, and what replaces it. To change most of it, give all of it back as "
    "`html`: what you leave out is lost, the signature and any quoted message included. An image "
    "stays only while its cid: source does."
)


def _html_notes(read: service.HtmlRead, offset: int) -> str:
    """What a read as HTML says after the envelope: how a draft's HTML goes back, what is missing,
    and which parts its images are."""
    draft = read.draft
    if read.body is None:
        if draft is not None and draft.lossy:
            return "\nIts HTML is not one an update could keep, so this is its text."
        return "\nIt has no HTML: this is its text."
    notes = []
    if draft is None:
        if not read.complete:
            notes.append("\nIts HTML is too long to give whole: the end is missing.")
    elif not draft.designed:
        notes.append(_GIVEN_BACK)
    if offset > 0 or read.body.next_offset is not None:
        notes.append(
            "\nThis is one piece of the HTML: read each with html true, and join them exactly as "
            "they are before using the whole."
        )
    if read.inline and offset == 0:
        lines = "\n".join(
            f"cid:{clean_header(image.content_id, 250)}: part {image.info.part}"
            for image in read.inline
        )
        notes.append(f"\nIts images' parts:\n{untrusted(lines)}")
    return "".join(notes)


def _draft(call: ToolCall, ref: str) -> Draft | None:
    """The draft at ``ref``; None when it is not one of the account's Drafts."""
    try:
        return service.read_draft(call.ctx, call.user_id, ref, via="mcp").draft
    except Refusal as refusal:
        if refusal.code in ("invalid_argument", "unsupported"):
            return None
        raise


def _draft_note(draft: Draft | None) -> str:
    """What a draft is begun for, and what an update would lose of it."""
    if draft is None:
        return ""
    notes = []
    if draft.answers is not None:
        notes.append(f"\nThis draft answers the message {format_ref(draft.answers)}.")
    elif draft.forwards is not None:
        notes.append(f"\nThis draft forwards the message {format_ref(draft.forwards)}.")
    elif draft.in_reply_to is not None:
        notes.append("\nThis draft answers a message, which thread_read may show.")
    if draft.designed:
        notes.append("\nThis draft was imported as built: it cannot be updated, only sent.")
    elif draft.lossy:
        notes.append(
            "\nThis draft has formatting, images or files an update does not "
            "keep; sent as it is, it goes whole."
        )
    return "".join(notes)


def _begun_replies(db: Session, call: ToolCall, view: MessageView) -> list[AnsweringDraft]:
    if view.message_id is None:
        return []
    return answering_drafts(db, call.user_id, call.ctx.reach, [view.message_id])


def _begun_note(begun: Sequence[AnsweringDraft], zone: str) -> str:
    """The drafts that answer the message already, so that an agent does not begin another."""
    if not begun:
        return ""

    def state(draft: AnsweringDraft) -> str:
        if draft.send_failed:
            return "its scheduled send failed"
        if draft.send_at is not None:
            return f"scheduled to be sent {format_date(draft.send_at, zone)}"
        return "not sent"

    drafts = "; ".join(
        f"{draft.ref} (account {draft.account}, saved {format_date(draft.saved_at, zone)}, "
        f"{state(draft)})"
        for draft in begun
    )
    return f"\nDraft replies to it: {drafts}."


async def _message_read(args: MessageReadArguments, call: ToolCall) -> types.CallToolResult:
    view, zone = await call.thread(
        lambda: (
            service.read_message(
                call.ctx,
                call.user_id,
                args.ref,
                offset=args.offset,
                include_quoted=args.include_quoted,
                raw_headers=args.raw_headers,
                marker=default_marker,
                via="mcp",
            ),
            call.ctx.time_zone(call.user_id),
        )
    )
    notes = await call.thread(
        lambda: service.scheduled_notes(
            call.ctx, call.user_id, [(view.ref, view.account, view.message_id)]
        )
    )
    body_notes = ""
    draft: Draft | None = None
    if args.html:
        as_html = await call.thread(
            lambda: service.read_html(
                call.ctx, call.user_id, args.ref, offset=args.offset, via="mcp"
            )
        )
        view = replace(view, body=as_html.body or view.body)
        body_notes = _html_notes(as_html, args.offset)
        draft = as_html.draft
    elif args.offset == 0 and "\\draft" in {flag.lower() for flag in view.flags}:
        try:
            draft = await call.thread(lambda: _draft(call, args.ref))
        except Refusal:  # the message was read, and is answered all the same
            body_notes = f"{_FORMATTED_DRAFT if view.has_html else ''}{_DRAFT_UNREAD}"
        if draft is not None and draft.html is not None and not draft.designed:
            body_notes = _FORMATTED_DRAFT
    names = await call.thread(lambda: _tag_names(call, bool(view.tags)))
    text = read_text(view, offset=args.offset, time_zone=zone, tools=TOOL_NAMES, tag_names=names)
    answer, back, begun = await call.db(
        lambda db: (
            service.receipt_answer(db, call.user_id, view),
            returned(db, call.user_id, view),
            _begun_replies(db, call, view),
        )
    )
    state = await call.thread(lambda: service.receipt_send_state(call.ctx, call.user_id, view))
    receipts = f"{_receipt_note(view, answer, state, zone)}{_returned_note(back, zone)}"
    drafts = f"{_draft_note(draft)}{_begun_note(begun, zone)}"
    return _dated(f"{text}{body_notes}{drafts}{receipts}", zone, notes_text(notes, zone))


async def _thread_read(args: ThreadReadArguments, call: ToolCall) -> types.CallToolResult:
    page, zone = await call.thread(
        lambda: (
            service.thread(call.ctx, call.user_id, args.ref, limit=args.limit, via="mcp"),
            call.ctx.time_zone(call.user_id),
        )
    )
    names = await call.thread(lambda: _tag_names(call, page.holds_tags))
    return _dated(thread_text(page, zone, names), zone, await page_notes(call, page.messages, zone))


async def _attachment_read(args: AttachmentReadArguments, call: ToolCall) -> types.CallToolResult:
    found = await call.thread(
        lambda: service.attachment(call.ctx, call.user_id, args.ref, args.part, via="mcp")
    )
    if is_text_type(found.type):
        return text_result(attachment_text(found))
    label = untrusted(attachment_label(found))
    data = base64.b64encode(found.data).decode("ascii")
    if found.type in DISPLAYED_IMAGES:
        return content_result(
            types.TextContent(type="text", text=label),
            types.ImageContent(type="image", data=data, mimeType=found.type),
        )
    return content_result(
        types.TextContent(type="text", text=f"{label}\n{ATTACHMENT_FILE_NOTE}"),
        types.EmbeddedResource(
            type="resource",
            resource=types.BlobResourceContents(
                # Named by the canonical ref: the service read the message, so it parses.
                uri=AnyUrl(f"mailroom://attachment/{format_ref(parse_ref(args.ref))}/{args.part}"),
                mimeType=found.type,
                blob=data,
            ),
        ),
    )


MAIL_READ_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="messages_list",
        title="List messages",
        description=(
            "The newest messages in one folder, one line each, newest first. Reading never "
            "marks mail as read."
        ),
        group="mail_read",
        arguments=MessagesListArguments,
        hints=MAILBOX_READ,
        run=_messages_list,
    ),
    Tool(
        name="messages_search",
        title="Search messages",
        description=(
            'Search one account or all ("*"), in one folder or all ("*": every folder except '
            "Junk and Trash; All Mail on Gmail), by arguments or a query in Mailroom's search "
            "syntax (with OR, - and parentheses). All given criteria must match. Results newest "
            "first, one line each."
        ),
        group="mail_read",
        arguments=MessagesSearchArguments,
        hints=MAILBOX_READ,
        run=_messages_search,
    ),
    Tool(
        name="message_read",
        title="Read a message",
        description=(
            "One message: its headers (Reply-To when it is not the From address), folder and "
            "state (read, flagged, answered…), mailing list, attachments, the images its body "
            "shows, by part number, and body as text; for a draft also its Bcc and the message it "
            "answers, and for a message the draft replies already begun. Quoted history and "
            "signatures are collapsed (include_quoted: true shows everything). Long bodies "
            "continue with `offset`. `html` shows the body as HTML instead, for changing a "
            "formatted draft. Never marks the message as read."
        ),
        group="mail_read",
        arguments=MessageReadArguments,
        hints=MAILBOX_READ,
        run=_message_read,
    ),
    Tool(
        name="thread_read",
        title="Show a conversation",
        description=(
            "The conversation a message belongs to, one line per message, newest first: its "
            "folder plus Sent (Gmail: the whole Gmail thread). Read any of them with "
            "message_read."
        ),
        group="mail_read",
        arguments=ThreadReadArguments,
        hints=MAILBOX_READ,
        run=_thread_read,
    ),
    Tool(
        name="attachment_read",
        title="Open an attachment",
        description=(
            "The content of one attachment, or of an image the body shows, by message ref and part "
            "number (as message_read lists them). Text comes back as text, images as images, "
            "anything else (PDF, office files…) as an embedded file. Size-capped."
        ),
        group="mail_read",
        arguments=AttachmentReadArguments,
        hints=MAILBOX_READ,
        run=_attachment_read,
    ),
)
