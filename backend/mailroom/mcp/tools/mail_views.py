"""Views: the user's saved views and the built-in ones (*All inboxes*, the views by folder role),
listed and read, over ``mailroom.mail.saved_views`` and ``mailroom.mail.service`` as the REST
routes are (``GET /mail/views``, ``GET /mail/views/{view}/messages``, ``POST /mail/search`` with
``view``). An agent asked about "my inbox" by a user with several accounts reads *All inboxes*
instead of naming each account. Part of ``mail_read``: nothing here changes a mailbox or a view.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final

from pydantic import BeforeValidator, Field, StrictBool

from mailroom.auth.users import BuiltInView
from mailroom.errors import Refusal
from mailroom.mail import saved_views, service, tags
from mailroom.mail.search_syntax import SearchSyntaxError, parse_search
from mailroom.mcp.tool import (
    MAILBOX_READ,
    READ,
    Arguments,
    JsonObject,
    Tool,
    ZonedArguments,
    id_from_text,
    text_result,
)
from mailroom.mcp.tools.mail_read import TOOL_NAMES, Limit, Line, SearchCursor
from mailroom.mcp.tools.scheduled import page_notes
from mailroom.models import SavedView
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import page_text

if TYPE_CHECKING:
    from collections.abc import Collection

    from mcp import types
    from sqlalchemy.orm import Session

    from mailroom.mail.search_syntax import ParsedSearch
    from mailroom.mcp.tool import ToolCall
    from mailroom_core.mail import Page, SearchQuery

_BUILT_IN: Final[dict[BuiltInView, tuple[str, str]]] = {
    "all_inboxes": ("All inboxes", "INBOX of every account"),
    "all_sent": ("All sent", "the Sent folder of every account"),
    "all_drafts": ("All drafts", "the Drafts folder of every account"),
    "all_archive": ("All archive", "the archive folder of every account (All Mail on Gmail)"),
    "all_junk": ("All junk", "the Junk folder of every account"),
    "all_trash": ("All trash", "the Trash folder of every account"),
}
"""Each built-in view's name in the sidebar and what it reads."""
_SCOPE_IN_VIEW: Final = "The view says where to read: give the query no in: or account:."


ViewKey = Annotated[
    Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | BuiltInView,
    BeforeValidator(id_from_text),
    Field(
        description=(
            "The view, as views_list gives it in `view`: all_inboxes, all_sent, all_drafts, "
            "all_archive, all_junk, all_trash, or a saved view's id."
        )
    ),
]


class ViewsListArguments(Arguments):
    pass


class ViewMessagesArguments(ZonedArguments):
    view: ViewKey
    query: Line | None = Field(
        default=None,
        description=(
            "Search the view's folders with Mailroom's search syntax, as messages_search's "
            "query takes it, but without in: or account:: the view says where. The view's own "
            "search is not applied: repeat its terms (views_list gives them); a view that is a "
            "search alone is searched with messages_search instead. Left out, the view's newest "
            "messages (a saved view keeping a search: its matches)."
        ),
    )
    subfolders: StrictBool = Field(
        default=False, description="all_inboxes only: INBOX's subfolders too."
    )
    limit: Limit = 20
    cursor: SearchCursor | None = None


def _sources(view: SavedView, reached: Collection[int]) -> list[JsonObject] | None:
    """The view's folders, of the accounts the caller reaches only (an app the user narrowed to
    some accounts learns nothing of the others')."""
    if view.sources is None:
        return None
    return [
        {"account_id": account, "folder": folder}
        for account, folder in view.sources
        if account in reached
    ]


def _views(call: ToolCall, db: Session) -> JsonObject:
    reached = set(service.account_ids(call.ctx, call.user_id))
    built_in: list[JsonObject] = [
        {"view": key, "name": name, "reads": reads} for key, (name, reads) in _BUILT_IN.items()
    ]
    saved: list[JsonObject] = [
        {
            "view": view.id,
            "name": view.name,
            "folders": _sources(view, reached),
            "query": view.query,
            "subfolders": view.subfolders,
        }
        for view in saved_views.views_of(db, call.user_id)
    ]
    return {"views": built_in + saved}


async def _views_list(args: ViewsListArguments, call: ToolCall) -> JsonObject:
    _ = args
    return await call.db(lambda db: _views(call, db))


def _parsed(line: str) -> ParsedSearch:
    try:
        parsed = parse_search(line)
    except SearchSyntaxError as error:
        raise error.refusal(coded_text=True) from None
    if parsed.folder is not None or parsed.account is not None:
        raise Refusal("invalid", "invalid_argument", _SCOPE_IN_VIEW)
    return parsed


def _search(call: ToolCall, db: Session, args: ViewMessagesArguments, query: SearchQuery) -> Page:
    """``query`` over the view's folders, as the REST search with ``view`` reads them."""
    searched = saved_views.searched_folders(
        call.ctx, db, call.user_id, args.view, subfolders=args.subfolders, via="mcp"
    )
    return service.search_folders(
        call.ctx,
        call.user_id,
        searched.sources,
        query,
        archives=searched.archives,
        subfolders=searched.subfolders,
        limit=args.limit,
        cursor=args.cursor,
        via="mcp",
    )


def _read(call: ToolCall, db: Session, args: ViewMessagesArguments) -> Page:
    """The view's newest messages, as the REST view list reads them (no quick filter, no quick
    view: an agent narrows with ``query``)."""
    view = saved_views.shown_view(db, call.user_id, args.view, subfolders=args.subfolders)
    role = view.role if isinstance(view, saved_views.RoleView) else None
    sources, query = (
        ([], None)
        if role is not None
        else saved_views.reading(
            call.ctx, db, call.user_id, view, subfolders=args.subfolders, via="mcp"
        )
    )
    return service.view_messages(
        call.ctx,
        call.user_id,
        sources,
        query,
        view=saved_views.view_tag(args.view),
        role=role,
        limit=args.limit,
        cursor=args.cursor,
        subfolders=isinstance(view, SavedView) and view.subfolders,
        via="mcp",
    ).page


async def _view_messages(args: ViewMessagesArguments, call: ToolCall) -> types.CallToolResult:
    query = None if args.query is None else _parsed(args.query).query()

    def work(db: Session) -> tuple[Page, str, dict[str, str]]:
        if tags.names_in(query):
            tags.check_named(db, call.user_id, query)
        page = _read(call, db, args) if query is None else _search(call, db, args, query)
        held = page.holds_tags
        names = tags.names_by_keyword(tags.tags_of(db, call.user_id)) if held else {}
        return page, call.ctx.time_zone(call.user_id), names

    page, zone, names = await call.db(work)
    empty = "No messages in this view." if query is None else "No matching messages."
    text = page_text(page, empty, zone, tools=TOOL_NAMES, folders=True, tag_names=names)
    notes = await page_notes(call, page.messages, zone)
    noted = f"\n{notes}" if notes else ""
    return text_result(f"{text}{noted}\nDates are in {zone}.")


MAIL_VIEWS_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="views_list",
        title="List views",
        description=(
            "The user's views, which read several folders, of several accounts, as one list: "
            "the built-in ones (all_inboxes: INBOX of every account; all_sent, all_drafts, "
            "all_archive, all_junk, all_trash: that folder of every account) and the views the "
            "user saved (by id, with their folders, their search or both). When the user names "
            'no account ("my inbox", "what came in today"), read all_inboxes with '
            "view_messages rather than one account."
        ),
        group="mail_read",
        arguments=ViewsListArguments,
        hints=READ,
        run=_views_list,
    ),
    Tool(
        name="view_messages",
        title="List or search a view",
        description=(
            "The newest messages of a view from views_list, every folder and account in it "
            "merged newest first, one line each naming its folder; with query, a search of the "
            "view's folders instead. Reading never marks mail as read."
        ),
        group="mail_read",
        arguments=ViewMessagesArguments,
        hints=MAILBOX_READ,
        run=_view_messages,
    ),
)
