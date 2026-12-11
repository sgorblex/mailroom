"""What more than one of the mail routes' modules uses: ``mail_router``, which each concern's
module registers on; the ``NotStored`` middleware and its ``Cache-Control`` value; the pattern of a
part number; the types of an account id and of a ref (``Ref`` in a path, ``BatchRef`` in a body);
the address and part models; and ``MatchRequest``, a search's body."""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Annotated, Final

from fastapi import APIRouter, Path
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from starlette.datastructures import MutableHeaders

from mailroom.errors import Refusal
from mailroom.mail import default_filters, filter_lines, quick_views, saved_views, service
from mailroom.mail.search_syntax import ParsedSearch, SearchSyntaxError, combined, parse_search
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import SearchQuery, Source

if TYPE_CHECKING:
    from sqlalchemy.orm import Session
    from starlette.types import ASGIApp, Message, Receive, Scope, Send

    from mailroom.auth.users import BuiltInView
    from mailroom_core.render import Address, PartInfo

_NO_STORE: Final = "private, no-store"
_PART: Final = r"^\d+(\.\d+)*$"


class NotStored:
    """What answers under ``prefix`` is the user's mail: no cache keeps it, whatever the status. As
    middleware outside the cross-site check, so that a refusal, the 401 of a missing session, a
    422 and that check's 403 carry ``Cache-Control: private, no-store`` too."""

    def __init__(self, app: ASGIApp, prefix: str) -> None:
        self.app = app
        self.prefix = prefix

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(self.prefix):
            await self.app(scope, receive, send)
            return

        async def not_stored(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = _NO_STORE
            await send(message)

        await self.app(scope, receive, not_stored)


mail_router = APIRouter(prefix="/mail")

Ref = Annotated[str, Path(min_length=1, max_length=service.MAX_REF_LENGTH)]


class MailAddress(BaseModel):
    name: str
    address: str

    @classmethod
    def of(cls, address: Address) -> MailAddress:
        return cls(name=address.name or "", address=address.address or "")


class MessagePart(BaseModel):
    part: str
    name: str
    type: str
    size: int

    @classmethod
    def of(cls, info: PartInfo) -> MessagePart:
        return cls(part=info.part, name=info.name or "", type=info.type, size=info.size)


BatchRef = Annotated[str, StringConstraints(min_length=1, max_length=service.MAX_REF_LENGTH)]


class FolderSource(BaseModel):
    """A folder of one of the user's accounts (``*``: its every folder), as a view names it."""

    model_config = ConfigDict(extra="forbid")

    account_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]
    folder: Annotated[str, Field(min_length=1, max_length=service.MAX_FOLDER)]


FolderSources = Annotated[
    list[FolderSource], Field(min_length=1, max_length=saved_views.MAX_SOURCES)
]


def _term(value: str | None) -> str | None:
    """An empty search field is no criterion."""
    return value if value else None


class MatchRequest(BaseModel):
    """A search's scope and criteria, in a body rather than the query string so that they stay
    out of access logs: a search's, and a count's and bulk action's over what it matches."""

    model_config = ConfigDict(extra="forbid")

    account: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | service.AllAccounts = (
        service.ALL_ACCOUNTS
    )
    folder: Annotated[str, Field(min_length=1, max_length=service.MAX_FOLDER)] = "INBOX"
    sender: Annotated[str | None, Field(alias="from", max_length=service.MAX_TERM)] = None
    to: Annotated[str | None, Field(max_length=service.MAX_TERM)] = None
    subject: Annotated[str | None, Field(max_length=service.MAX_TERM)] = None
    text: Annotated[str | None, Field(max_length=service.MAX_TERM)] = None
    since: date | None = None
    before: date | None = None
    unread: bool | None = None
    flagged: bool | None = None
    handled: bool | None = None
    has_attachment: bool | None = None
    gmail_query: Annotated[str | None, Field(max_length=service.MAX_TERM)] = None
    line: Annotated[str | None, Field(alias="query", max_length=service.MAX_LINE)] = None
    """A line of the search syntax, ANDed with the fields: how its groups (OR, ``-``,
    parentheses) are asked for. Not ``in:`` or ``account:``, which ``account`` and ``folder``
    say."""
    subfolders: bool = False
    sources: FolderSources | None = None
    """Folders of any of the user's accounts searched together, in place of ``account`` and
    ``folder``; with ``subfolders``, each one's subfolders too (but ``*``'s)."""
    default_filter: bool = False
    """Apply the default filter of the folder searched (of the saved view, a search's
    ``view``), if it has one; not over ``sources``, every account or every folder."""
    quick_view: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | None = None
    """One of the user's quick views: its filter, ANDed, and for a search its order."""
    quick_view_query: Annotated[str | None, Field(max_length=service.MAX_LINE)] = None
    """The filter ``quick_view`` had when the client read its list (null: none): refused when it
    has another now (``quick_view_changed``), so that nothing the list never showed is acted on."""

    def searched_sources(self) -> list[Source] | None:
        """``sources``, None when not given; ``scope_conflict`` beside ``account``, ``folder`` or
        a ``view``."""
        if self.sources is None:
            return None
        if self.model_fields_set & {"account", "folder", "view"}:
            raise Refusal("invalid", "scope_conflict", _SOURCES_AND_SCOPE)
        return [Source(source.account_id, source.folder) for source in self.sources]

    def query(self) -> SearchQuery:
        """The criteria; ``invalid_argument`` for a ``query`` that does not parse, names a scope
        or gives a field another value."""
        given = SearchQuery(
            sender=_term(self.sender),
            to=_term(self.to),
            subject=_term(self.subject),
            text=_term(self.text),
            since=self.since,
            before=self.before,
            unread=self.unread,
            flagged=self.flagged,
            handled=self.handled,
            has_attachment=self.has_attachment,
            gmail_query=_term(self.gmail_query),
        )
        if not self.line:
            return given
        try:
            parsed = combined(_parsed(given), parse_search(self.line), _DISAGREE)
        except SearchSyntaxError as error:
            raise error.refusal() from None
        if parsed.folder is not None or parsed.account is not None:
            raise Refusal("invalid", "invalid_argument", _SCOPE_IN_LINE)
        return parsed.query(given.gmail_query)

    def filtered_query(
        self, db: Session, user_id: int, view: int | BuiltInView | None = None
    ) -> SearchQuery:
        """``query()``, with the filter of ``quick_view``, and with ``default_filter`` the default
        filter of the folder searched, or of ``view`` (a search's) when it is a saved view's id."""
        query = self.query()
        chosen = quick_views.asked(db, user_id, self.quick_view)
        if chosen is not None:
            if (
                "quick_view_query" in self.model_fields_set
                and self.quick_view_query != chosen.query
            ):
                raise Refusal("conflict", "quick_view_changed", _QUICK_VIEW_CHANGED)
            query = filter_lines.applied(query, chosen.query)
        if not self.default_filter or self.sources is not None:
            return query
        line = None
        if view is not None:
            if isinstance(view, int):
                line = default_filters.view_filter(db, user_id, view)
        elif isinstance(self.account, int) and self.folder != service.ALL_FOLDERS:
            line = default_filters.folder_filter(db, user_id, self.account, self.folder)
        return filter_lines.applied(query, line)


_QUICK_VIEW_CHANGED: Final = "The quick view's filter was changed: read the list again."
_DISAGREE: Final = "query and the other fields give one criterion different values."
_SCOPE_IN_LINE: Final = "query takes no in: or account:; account and folder say where."
_SOURCES_AND_SCOPE: Final = "Give sources, or an account and a folder, or a view: one of them."


def _parsed(query: SearchQuery) -> ParsedSearch:
    return ParsedSearch(
        sender=query.sender,
        to=query.to,
        subject=query.subject,
        text=query.text,
        since=query.since,
        before=query.before,
        unread=query.unread,
        flagged=query.flagged,
        has_attachment=query.has_attachment or None,  # false is no criterion
        handled=query.handled,
    )
