"""Reading mail, which changes nothing: message pages, search, one message, its HTML as a
standalone document, part downloads, its source as a download, its printable page and a filter
drafted from it."""

from __future__ import annotations

import base64
import hashlib
import math
import re
import unicodedata
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Final, Literal, Self
from urllib.parse import quote

from fastapi import Path, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from mailroom.api.deps import AccountId, Context, CurrentUser, DbSession
from mailroom.api.refusals import refused
from mailroom.api.routes.mail._shared import (
    _NO_STORE,
    _PART,
    MailAddress,
    MatchRequest,
    MessagePart,
    Ref,
    mail_router,
)
from mailroom.api.routes.mail.invites import InviteInfo
from mailroom.api.routes.mail.receipts import ReceiptAsked, ReceiptBack
from mailroom.api.token_access import open_to_tokens
from mailroom.auth.users import BuiltInView
from mailroom.database import release_connection
from mailroom.filters.drafts import MessageDraft, message_draft
from mailroom.mail import (
    filter_lines,
    quick_views,
    remote_senders,
    saved_views,
    sender_views,
    service,
    unsubscribe,
)
from mailroom.mail.arrival_images import shown_unasked
from mailroom.mail.print_page import printable_page
from mailroom.mail.returned_receipts import returned
from mailroom.mail.tags import ids_of, read_tags, tags_of
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import DISPLAYED_IMAGES, FORWARDED, SearchQuery

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from sqlalchemy.orm import Session

    from mailroom.context import AppContext
    from mailroom.mail.returned_receipts import Returned
    from mailroom.models import QuickView, Tag
    from mailroom_core.mail import MessageSummary, MessageView, Page, PageFailure
    from mailroom_core.render import Address

PAGE_SIZE: Final = 25
MAX_PAGE_SIZE: Final = 50

HEIGHT_SCRIPT: Final = (
    "(()=>{const b=document.body,s=()=>parent.postMessage({mailroomHeight:"
    "Math.ceil(b.getBoundingClientRect().height)},'*');new ResizeObserver(s).observe(b);s()})()"
)
"""Ours, run by the HTML view: it tells the frame's parent the document's height as
it changes, so the message view grows the frame to it and scrolls as one page. Nothing else but
``IMAGE_SCRIPT`` may run (the CSP admits each by its hash only), and the document keeps its opaque
origin."""
IMAGE_SCRIPT: Final = (
    "(()=>{const b=document.currentScript.previousElementSibling,n=b.dataset.mailroomImage;"
    'for(const i of document.querySelectorAll(`img[data-mailroom-image="${n}"]`))'
    "i.src=b.textContent;b.remove()})()"
)
"""Ours too, after each of the image blocks that end the HTML view (``_images_last``): it gives
the images named by the block just before it the ``data:`` URI that block holds."""


def _script_hash(script: str) -> str:
    return f"'sha256-{base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()}'"


HTML_CSP: Final = (
    "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; "
    f"script-src {_script_hash(HEIGHT_SCRIPT)} {_script_hash(IMAGE_SCRIPT)}; "
    "style-src 'unsafe-inline'; img-src {images}; frame-ancestors 'self'; base-uri 'none'"
)
"""The HTML view's policy: the document is framed by the SPA only, in an opaque origin, runs
only ``HEIGHT_SCRIPT`` and ``IMAGE_SCRIPT``, and loads only inlined images (``data:``), plus the
image proxy's (``'self'``, the origin of the document's URL, sandboxed or not) once the reader
reveals remote content, or any host's images for a user who turned the proxy off; never CSS or
fonts."""
PART_CSP: Final = "default-src 'none'; sandbox"
PRINT_CSP: Final = (
    "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; "
    "style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; "
    "form-action 'none'"
)
"""The printable page's policy: a tab of its own, never framed, running nothing and loading
only its inlined images; its links open apart from it."""
_PRIVATE: Final = {
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": _NO_STORE,
}
_SERVED_TEXT: Final = frozenset(
    {"text/plain", "text/csv", "text/markdown", "text/calendar", "application/json"}
)
"""Downloads that keep their type beside the displayed images; any other is a plain file."""
_MAX_FILENAME: Final = 150

_DOCUMENT: Final = (
    "<!doctype html>\n"
    '<html><head><meta charset="utf-8">'
    '<meta name="referrer" content="no-referrer">'
    '<base target="_blank">'
    "<style>{style}"
    "img{{max-width:100%;height:auto}}</style>"
    "</head><body>{body}<script>{script}</script>{images}</body></html>\n"
)
_INLINED_IMAGE: Final = re.compile(
    r'(<img\b[^<>]*? )src="(data:image/[a-z]+;base64,[A-Za-z0-9+/=]{2048,})"'
)
"""An image inlined in ``safe_html``'s output, which escapes ``<`` in text and ``"`` in attributes,
so this is always an ``<img>``'s own source. Base64 alone, so a URI cannot end the script element
it is moved to; any other, and a small one, stays where it is."""
_AWAITED: Final = "img[data-mailroom-image]:not([src]){visibility:hidden}"
"""An image still to come is a blank, not a broken image."""
_PADDING: Final = 12
_FIT: Final = ".mailroom-fit"
"""The block ``html_document`` wraps the message in: ``safe_html`` keeps no ``class``, so no
element of the message can be it."""
_LIGHT: Final = (
    ":root{color-scheme:light}"
    f"body{{margin:0;padding:{_PADDING}px;background:#fff;color:#000;overflow-wrap:anywhere}}"
    f"{_FIT}{{overflow-x:auto}}"
)
"""The light document's styles; the fit block scrolls sideways whatever is wider than the frame,
the fallback when the message's layout width is unknown or past what ``_fit_style`` fits."""
_FIT_STEP: Final = 20
_FIT_FLOOR: Final = 280
"""``_fit_style`` steps the zoom every ``_FIT_STEP`` pixels of frame width down to
``_FIT_FLOOR``, narrower than any phone: below it the zoom stays the floor's."""
ORIGINAL_TARGET: Final = "mailroom-original"
"""The id the dark document gives its fragment target: ``#mailroom-original`` shows the message's
own colours, any other fragment the dark ones, so that the client switches with the URL's fragment
alone, a same-document navigation with no request and no script. ``safe_html`` keeps no ``id`` or
``name``, so no element of the message can be the target."""
_UNLESS_ORIGINAL: Final = f":root:not(:has(#{ORIGINAL_TARGET}:target))"
_TARGET: Final = f'<span id="{ORIGINAL_TARGET}" hidden></span>'
_DARK: Final = (
    f"{_UNLESS_ORIGINAL}{{color-scheme:dark}}"
    f"{_UNLESS_ORIGINAL} body{{background:#121212;color:#e8e8e8}}"
    f"{_UNLESS_ORIGINAL} a{{color:#8ab4f8}}{_UNLESS_ORIGINAL} a:visited{{color:#c58af9}}"
)
"""Dark colours for HTML that sets none of its own, over ``_LIGHT``."""
_INVERTED: Final = (
    f"{_UNLESS_ORIGINAL}{{background:#121212}}"
    f"{_UNLESS_ORIGINAL} body{{box-sizing:border-box;min-height:100vh;background:#ededed;"
    "filter:invert(1) hue-rotate(180deg)}"
    f"{_UNLESS_ORIGINAL} img{{filter:invert(1) hue-rotate(180deg)}}"
)
"""HTML that sets its own colours, over ``_LIGHT``: inverted with its hues kept, and its images
inverted back: img alone, since safe_html keeps no picture or video and no CSS url(). The body is
inverted rather than the root, whose filter not every browser applies to the canvas: the root's
background is what the body's turns into."""

Cursor = Annotated[str | None, Query(max_length=service.MAX_CURSOR)]
Limit = Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)]
Group = Annotated[
    Literal["thread"] | None,
    Query(description="thread: by conversation, where the page is read from the mail index."),
]
ListOrder = Literal["newest", "oldest"]
Order = Annotated[
    ListOrder | None,
    Query(
        description="oldest: oldest first, where the mail index holds all the page reads; the "
        "answer's order says. Without it, the quick view's, else newest."
    ),
]
QuickViewAsked = Annotated[
    int | None,
    Query(
        ge=1,
        le=MAX_SAFE_INTEGER,
        description="One of the user's quick views: its filter and its order apply.",
    ),
]
THREAD_SIZE: Final = 30


def oldest_first(order: ListOrder | None, quick_view: QuickView | None) -> bool:
    """Whether a read is asked oldest first: by ``order``, else by its quick view."""
    if order is not None:
        return order == "oldest"
    return quick_view is not None and quick_view.oldest_first


def _addresses(addresses: Iterable[Address]) -> list[MailAddress]:
    return [MailAddress.of(address) for address in addresses]


class Flags(BaseModel):
    seen: bool
    flagged: bool
    answered: bool
    forwarded: bool
    draft: bool
    handled: bool

    @classmethod
    def of(cls, flags: Iterable[str], *, handled: bool) -> Flags:
        lowered = {flag.lower() for flag in flags}
        return cls(
            seen="\\seen" in lowered,
            flagged="\\flagged" in lowered,
            answered="\\answered" in lowered,
            forwarded=FORWARDED.lower() in lowered,
            draft="\\draft" in lowered,
            handled=handled,
        )


class ScheduledMarkOut(BaseModel):
    """A held send as a list row shows it: when it goes, or ``failed`` when it will not."""

    send_at: datetime
    failed: bool

    @classmethod
    def of(cls, mark: service.ScheduledMark | None) -> ScheduledMarkOut | None:
        return None if mark is None else cls(send_at=mark.send_at, failed=mark.failed)


class MessageItem(BaseModel):
    ref: str
    account_id: int
    folder: str
    date: datetime | None
    from_: MailAddress = Field(serialization_alias="from")
    subject: str
    message_id: str | None = None
    flags: Flags
    has_attachments: bool
    preview: str
    size: int
    listed_folder: str | None = None
    """The folder the row was listed under when not its own: on Gmail, a row read from the index
    names All Mail, listed under INBOX or a label's folder. Sent back as the ref's
    ``source_folders`` entry, an action acts there."""
    scheduled: ScheduledMarkOut | None = None
    """The message is a draft held to send later (or one whose held send failed)."""
    tags: list[int] = Field(default_factory=list)
    """The ids of the user's tags it holds, in their order."""

    @classmethod
    def of(
        cls,
        summary: MessageSummary,
        marks: service.ScheduledMarks = service.NO_MARKS,
        tags: Sequence[Tag] | None = None,
    ) -> MessageItem:
        sender = summary.sender[0] if summary.sender else None
        return cls(
            ref=summary.ref,
            account_id=summary.account,
            folder=summary.folder,
            date=summary.date,
            from_=MailAddress(name="", address="") if sender is None else MailAddress.of(sender),
            subject=summary.subject,
            message_id=summary.message_id,
            flags=Flags.of(summary.flags, handled=summary.handled),
            has_attachments=summary.has_attachments,
            preview=summary.preview or "",
            size=summary.size,
            listed_folder=summary.listed_folder
            if isinstance(summary, service.ListedSummary)
            else None,
            scheduled=ScheduledMarkOut.of(marks.of_message(summary.message_id)),
            tags=ids_of(tags or (), summary.tags),
        )


class SourceFailure(BaseModel):
    account_id: int
    folder: str | None
    code: str

    @classmethod
    def of(cls, failure: PageFailure) -> SourceFailure:
        return cls(account_id=failure.account, folder=failure.folder, code=failure.code)


class ConversationItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    count: int
    unread: int
    participants: list[str]
    """The first senders (a display name, else the address), in the order they first wrote, at
    most four."""
    has_attachments: bool
    flagged: bool
    refs: list[str]
    """The messages an action on the conversation takes, newest first: every one in the source
    read but the user's own copies (Sent and Drafts; on Gmail labelled so), unless it holds
    nothing else."""
    listed_folders: dict[str, str]
    """The folder each of ``refs`` was listed under, where it is not its own (as a message's
    ``listed_folder``)."""
    latest_from_new_sender: bool
    """Its latest message's sender neither wrote nor was written to in any other of its
    messages; false for a conversation of one."""
    scheduled: ScheduledMarkOut | None = None
    """A reply to it is held to send later (or its held send failed)."""


class MessagePage(BaseModel):
    messages: list[MessageItem]
    next_cursor: str | None
    failures: list[SourceFailure]
    conversations: list[ConversationItem] | None = None
    """With ``group=thread``, each message's conversation (the message is its latest); null when
    the page is not grouped: not asked, or read live."""
    order: ListOrder = "newest"
    """The order its messages are in: ``newest`` first although ``oldest`` was asked when some
    of them are read live."""

    @classmethod
    def of(
        cls,
        page: Page,
        marks: service.ScheduledMarks = service.NO_MARKS,
        tags: Sequence[Tag] | None = None,
    ) -> MessagePage:
        """``page``, each held draft and each conversation a held draft answers marked as
        ``marks`` has them; ``tags``: the user's, which each message's ``tags`` name by id."""
        grouped = page.conversations if isinstance(page, service.ConversationPage) else None
        return cls(
            messages=[MessageItem.of(summary, marks, tags) for summary in page.messages],
            next_cursor=page.next_cursor,
            failures=[SourceFailure.of(failure) for failure in page.failures],
            conversations=None
            if grouped is None
            else [
                ConversationItem.model_validate(c).model_copy(
                    update={"scheduled": ScheduledMarkOut.of(marks.of_thread(c.key))}
                )
                for c in grouped
            ],
            order="oldest"
            if isinstance(page, service.IndexPage) and page.oldest_first
            else "newest",
        )


class BodyText(BaseModel):
    content: str
    removed_chars: int
    incomplete: bool
    next_offset: int | None
    quoted_omitted: bool
    """Quoted history or a signature was left out: ``include_quoted=true`` shows it. Nothing in
    ``content`` marks the gap; the client offers to show it."""


class ListLinks(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str | None
    name: str | None
    archive: str | None
    post: str | None
    help: str | None
    unsubscribe_https: str | None
    unsubscribe_mailto: str | None
    one_click: bool
    unsubscribe_fields: int
    unsubscribe_post_fields: int


class AuthResult(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    method: str
    result: str
    header_d: str | None
    header_b: str | None
    header_from: str | None


class AuthResults(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    authserv_id: str | None
    results: list[AuthResult]


class DkimSignature(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    d: str
    b: str
    h: list[str]


class HeaderInfo(BaseModel):
    """What mailroom-core parsed from the list, authentication and delivery fields: the
    sender's or a relay's words, none of them verified yet."""

    model_config = ConfigDict(from_attributes=True)

    mailing_list: ListLinks | None
    authentication: list[AuthResults]
    dkim_signatures: list[DkimSignature]
    from_fields: int
    delivered_to: list[str]
    truncated: bool


class AuthenticationVerdict(BaseModel):
    """The account's own authentication server's verdict: all null unless ``verified``."""

    model_config = ConfigDict(from_attributes=True)

    verified: bool
    spf: str | None
    spf_domain: str | None
    """The domain SPF checked, as an ASCII host name."""
    dkim: str | None
    dkim_domain: str | None
    """The signing domain of the DKIM result, likewise."""
    dmarc: str | None
    dmarc_pass: bool
    from_domain: str | None


class LookalikeInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    domain: str
    """The From domain, in IDNA form."""
    imitates: str | None
    """The domain it looks like; None when it only mixes letters of different alphabets."""


class MessageDetail(BaseModel):
    ref: str
    account_id: int
    folder: str
    from_: MailAddress | None = Field(serialization_alias="from")
    to: list[MailAddress]
    cc: list[MailAddress]
    reply_to: list[MailAddress]
    date: datetime | None
    subject: str
    message_id: str | None
    flags: Flags
    text: BodyText
    has_html: bool
    remote_images: int
    """Remote images the HTML asks for, blocked until the reader shows them; 0 without HTML."""
    loadable_remote_images: int
    """Of those, the ``<img>`` sources that ``remote=1`` shows; the others stay blocked."""
    attachments: list[MessagePart]
    calendar: MessagePart | None
    invite: InviteInfo | None
    receipt: ReceiptAsked | None
    """The read receipt it asks for, and what the user answered."""
    receipts_back: list[ReceiptBack] | None
    """The read receipts that came back for the user's own message, first come first; null when it
    asked for none."""
    headers: HeaderInfo
    sender_mismatch: bool
    """The From display name names another address or domain than ``from.address``."""
    lookalike: LookalikeInfo | None
    """The From domain looks like another one."""
    sent_to: str | None
    """The account's identity the message arrived at."""
    authentication: AuthenticationVerdict
    remote_trusted: bool
    """The user shows this sender's remote content without asking, and DMARC passed for the
    message's one From: the client asks for the HTML with ``remote=sender``."""
    remote_held: bool
    """Mailroom has all its remote images and may show them without asking
    (``arrival_images.shown_unasked``): the client asks for the HTML with ``remote=held``."""
    one_click_unsubscribe: bool
    """``POST /messages/{ref}/unsubscribe`` would post: the account's server vouches for it."""
    preferred_view: sender_views.View
    """The view the message opens in: ``html`` when it has HTML, unless the user reads its
    sender as text (``/sender-views``)."""
    tags: list[int]
    """The ids of the user's tags it holds, in their order."""

    @classmethod
    def of(
        cls,
        view: MessageView,
        *,
        zone: str,
        remote_trusted: bool,
        remote_held: bool,
        one_click_unsubscribe: bool,
        preferred_view: sender_views.View,
        tags: Sequence[Tag],
        answer: service.ReceiptAnswer | None,
        receipts_back: Sequence[Returned] | None,
    ) -> MessageDetail:
        body = view.body
        return cls(
            ref=view.ref,
            account_id=view.account,
            folder=view.folder,
            from_=MailAddress.of(view.sender[0]) if view.sender else None,
            to=_addresses(view.to),
            cc=_addresses(view.cc),
            reply_to=_addresses(view.reply_to),
            date=view.date,
            subject=view.subject,
            message_id=view.message_id,
            flags=Flags.of(view.flags, handled=view.handled),
            text=BodyText(
                content="",
                removed_chars=0,
                incomplete=False,
                next_offset=None,
                quoted_omitted=False,
            )
            if body is None
            else BodyText(
                content=body.text,
                removed_chars=body.removed_chars,
                incomplete=body.incomplete,
                next_offset=body.next_offset,
                quoted_omitted=body.quoted_lines + body.signature_lines > 0,
            ),
            has_html=view.has_html,
            remote_images=view.remote_images or 0,
            loadable_remote_images=view.loadable_remote_images or 0,
            attachments=[MessagePart.of(info) for info in view.attachments],
            calendar=None if view.calendar is None else MessagePart.of(view.calendar),
            invite=None
            if view.invite is None
            else InviteInfo.of(view.invite, view.answers_invite, zone),
            receipt=None if view.receipt is None else ReceiptAsked.of(view.receipt, answer),
            receipts_back=None
            if receipts_back is None
            else [ReceiptBack.of(back, view.receipts_asked_of or ()) for back in receipts_back],
            headers=HeaderInfo.model_validate(view.headers),
            sender_mismatch=view.sender_mismatch,
            lookalike=None
            if view.lookalike is None
            else LookalikeInfo.model_validate(view.lookalike),
            sent_to=view.sent_to,
            authentication=AuthenticationVerdict.model_validate(view.authentication),
            remote_trusted=remote_trusted,
            remote_held=remote_held,
            one_click_unsubscribe=one_click_unsubscribe,
            preferred_view=preferred_view,
            tags=ids_of(tags, view.tags),
        )


@mail_router.get("/accounts/{account_id}/messages")
@open_to_tokens("mail_read")
def messages(
    account_id: AccountId,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    folder: Annotated[str, Query(min_length=1, max_length=service.MAX_FOLDER)] = "INBOX",
    limit: Limit = PAGE_SIZE,
    cursor: Cursor = None,
    subfolders: bool = False,
    group: Group = None,
    order: Order = None,
    quick_view: QuickViewAsked = None,
) -> MessagePage:
    chosen = quick_views.asked(db, user.id, quick_view)
    oldest = oldest_first(order, chosen)
    line = None if chosen is None else chosen.query
    tags = tags_of(db, user.id)
    release_connection(db)
    if line is not None:
        filtered = service.search(
            ctx,
            user.id,
            account_id,
            folder,
            filter_lines.applied(SearchQuery(), line),
            limit=limit,
            cursor=cursor,
            subfolders=subfolders,
            group=group == "thread",
            oldest=oldest,
            via=ctx.origin.via,
        )
        return MessagePage.of(filtered, service.scheduled_marks(ctx, user.id), tags)
    page = service.list_messages(
        ctx,
        user.id,
        account_id,
        folder,
        limit=limit,
        cursor=cursor,
        subfolders=subfolders,
        group=group == "thread",
        oldest=oldest,
        via=ctx.origin.via,
    )
    return MessagePage.of(page, service.scheduled_marks(ctx, user.id), tags)


class SearchRequest(MatchRequest):
    view: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | BuiltInView | None = None
    """A saved view of folders to search in (one keeping a search too: its folders, the criteria
    being the caller's), or a built-in view (All inboxes, with
    ``subfolders`` INBOX's subfolders too; a view by role), in place of ``account`` and
    ``folder``."""
    limit: Annotated[int, Field(ge=1, le=MAX_PAGE_SIZE)] = PAGE_SIZE
    cursor: Annotated[str | None, Field(max_length=service.MAX_SEARCH_CURSOR)] = None
    group: Literal["thread"] | None = None
    order: ListOrder | None = None
    """Without it, the ``quick_view``'s, else ``newest``."""

    @model_validator(mode="after")
    def _one_scope(self) -> Self:
        refused = {"account", "folder"}
        if self.view != saved_views.ALL_INBOXES:
            refused.add("subfolders")
        if self.view is not None and self.model_fields_set & refused:
            msg = "Give a view, or an account and a folder, not both."
            raise ValueError(msg)
        return self


@mail_router.post("/search")
@open_to_tokens("mail_read")
def search(request: SearchRequest, ctx: Context, db: DbSession, user: CurrentUser) -> MessagePage:
    chosen = request.searched_sources()
    quick_view = quick_views.asked(db, user.id, request.quick_view)
    oldest = oldest_first(request.order, quick_view)
    if chosen is not None:
        query = request.filtered_query(db, user.id)
        tags = tags_of(db, user.id)
        release_connection(db)
        page = service.search_folders(
            ctx,
            user.id,
            service.own_sources(ctx, user.id, chosen),
            query,
            limit=request.limit,
            cursor=request.cursor,
            group=request.group == "thread",
            oldest=oldest,
            subfolders=request.subfolders,
            bound=True,
            via=ctx.origin.via,
        )
        return MessagePage.of(page, service.scheduled_marks(ctx, user.id), tags)
    if request.view is not None:
        searched = saved_views.searched_folders(
            ctx, db, user.id, request.view, subfolders=request.subfolders, via=ctx.origin.via
        )
        query = request.filtered_query(db, user.id)
        tags = tags_of(db, user.id)
        release_connection(db)
        page = service.search_folders(
            ctx,
            user.id,
            searched.sources,
            query,
            archives=searched.archives,
            subfolders=searched.subfolders,
            limit=request.limit,
            cursor=request.cursor,
            group=request.group == "thread",
            oldest=oldest,
            via=ctx.origin.via,
        )
        return MessagePage.of(page, service.scheduled_marks(ctx, user.id), tags)
    query = request.filtered_query(db, user.id)
    tags = tags_of(db, user.id)
    release_connection(db)
    page = service.search(
        ctx,
        user.id,
        request.account,
        request.folder,
        query,
        limit=request.limit,
        cursor=request.cursor,
        subfolders=request.subfolders,
        group=request.group == "thread",
        oldest=oldest,
        via=ctx.origin.via,
    )
    return MessagePage.of(page, service.scheduled_marks(ctx, user.id), tags)


@mail_router.get("/messages/{ref}/thread")
@open_to_tokens("mail_read")
def thread(
    ref: Ref,
    ctx: Context,
    user: CurrentUser,
    limit: Limit = THREAD_SIZE,
) -> MessagePage:
    """The conversation of the message ``ref`` names, newest first, read live: its folder and
    Sent (on Gmail, its thread in All Mail)."""
    page = service.thread(ctx, user.id, ref, limit=limit, via=ctx.origin.via)
    return MessagePage.of(page, service.scheduled_marks(ctx, user.id), read_tags(ctx, user.id))


@mail_router.get("/messages/{ref}")
@open_to_tokens("mail_read")
def message(
    ref: Ref,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    offset: Annotated[int, Query(ge=0)] = 0,
    include_quoted: bool = False,
) -> MessageDetail:
    view = service.read_message(
        ctx,
        user.id,
        ref,
        offset=offset,
        include_quoted=include_quoted,
        remote_check=True,
        via=ctx.origin.via,
    )
    offered = unsubscribe.offered(ctx, user.id, view)
    sender = remote_senders.verified_sender(view)
    trusted = sender is not None and remote_senders.remembered(db, user.id, sender)
    sources = () if view.html_view is None else view.html_view.remote_sources
    return MessageDetail.of(
        view,
        zone=ctx.time_zone_in(db, user.id),
        remote_trusted=trusted,
        remote_held=shown_unasked(db, user.id, view.account, view.folder, sources),
        one_click_unsubscribe=offered,
        preferred_view=sender_views.preferred_view(db, user.id, view),
        tags=tags_of(db, user.id),
        answer=service.receipt_answer(db, user.id, view),
        receipts_back=returned(db, user.id, view),
    )


class WholeText(BaseModel):
    to: list[MailAddress]
    cc: list[MailAddress]
    content: str


@mail_router.get("/messages/{ref}/text")
@open_to_tokens("mail_read")
def message_text(ref: Ref, ctx: Context, user: CurrentUser) -> WholeText:
    """The message's whole text, quotes included, and its recipients: what a device keeps to
    search offline, in one read."""
    view = service.whole_text(ctx, user.id, ref, via=ctx.origin.via)
    return WholeText(
        to=_addresses(view.to),
        cc=_addresses(view.cc),
        content="" if view.body is None else view.body.text,
    )


def html_headers(*, remote: bool, direct: bool = False) -> dict[str, str]:
    """The HTML view's own headers; the nginx ``/api/`` location adds no CSP of its own.
    ``direct``: the images shown come from their own servers, not the image proxy."""
    images = "data:"
    if remote:
        images = "data: https: http:" if direct else "data: 'self'"
    return {
        "Content-Security-Policy": HTML_CSP.format(images=images),
        "Referrer-Policy": "no-referrer",
        **_PRIVATE,
    }


def _fit_style(width: int) -> str:
    """Rules that fit a message laid out ``width`` pixels wide (``SafeHtml.layout_width``) to a
    narrower frame, as phone mail apps do: the fit block at least that wide, zoomed out in steps
    of frame width (``_FIT_STEP``), each step's zoom the one that fits its narrowest frame. Media
    queries and ``zoom``, so nothing in the frame runs; a browser without ``zoom`` scrolls."""
    rules = [f"{_FIT}{{min-width:{width}px}}"]
    edge = width + 2 * _PADDING
    while edge > _FIT_FLOOR:
        lower = max(edge - _FIT_STEP, _FIT_FLOOR)
        zoom = math.floor((lower - 2 * _PADDING) * 1000 / width) / 1000
        rules.append(f"@media (width<{edge}px){{{_FIT}{{zoom:{zoom:.3f}}}}}")
        edge = lower
    return "".join(rules)


def _images_last(body: str) -> tuple[str, str]:
    """``body`` with its larger inlined images taken out, each marked ``data-mailroom-image`` (an
    attribute ``safe_html`` keeps on no element), and the blocks that bring them back: megabytes
    of images then come after the text and ``HEIGHT_SCRIPT``, so the whole message shows at once
    and each image as it arrives. An image used twice is sent once."""
    numbers: dict[str, int] = {}

    def taken(match: re.Match[str]) -> str:
        number = numbers.setdefault(match[2], len(numbers))
        return f'{match[1]}data-mailroom-image="{number}"'

    text = _INLINED_IMAGE.sub(taken, body)
    return text, "".join(
        f'<script type="text/plain" data-mailroom-image="{number}">{uri}</script>'
        f"<script>{IMAGE_SCRIPT}</script>"
        for uri, number in numbers.items()
    )


def html_document(
    fragment: str,
    *,
    dark: bool = False,
    sets_colours: bool = False,
    layout_width: int | None = None,
) -> str:
    """mailroom-core's sanitised fragment in a minimal document: UTF-8, links in a new
    top-level context (``safe_html`` also sets ``target`` and ``rel`` on each), the message in a
    block that scrolls sideways what is wider than the frame and, given its ``layout_width``,
    zooms it out to fit a narrower frame (``_fit_style``). ``dark`` adapts it to a dark theme
    with CSS alone: dark colours when the fragment sets none of its own, else
    (``sets_colours``) the inverted page with its images inverted back; the same document shows
    the original colours when its URL's fragment is ``#mailroom-original``
    (``ORIGINAL_TARGET``). ``HEIGHT_SCRIPT`` follows the message, telling the frame its height,
    then its larger inlined images (``_images_last``)."""
    style = _LIGHT if layout_width is None else _LIGHT + _fit_style(layout_width)
    text, images = _images_last(fragment)
    body = f'<div class="{_FIT[1:]}">{text}</div>'
    if images:
        style += _AWAITED
    if dark:
        style += _INVERTED if sets_colours else _DARK
        body = _TARGET + body
    return _DOCUMENT.format(style=style, body=body, script=HEIGHT_SCRIPT, images=images)


Remote = bool | Literal["sender", "held"]
"""The HTML view's ``remote``: shown (the user asked, here and now) or not; or, as the request is
answered (``shows_remote``), ``sender``, shown only if the message's sender is trusted, or
``held``, only if Mailroom has them all, and then from its copies alone."""


def shows_remote(ctx: AppContext, db: Session, user_id: int, ref: str, remote: Remote) -> bool:
    """Whether the HTML view keeps remote images: ``remote`` as asked, or for ``sender``, whether
    the user remembers the message's verified sender now, whatever a read the client kept said;
    for ``held``, whether Mailroom has them all now (``service.shows_held``)."""
    if isinstance(remote, bool):
        return remote
    if remote == "held":
        held = service.shows_held(ctx, db, user_id, ref, via=ctx.origin.via)
        release_connection(db)
        return held
    sender = service.checked_sender(ctx, user_id, ref, via=ctx.origin.via)
    shown = sender is not None and remote_senders.remembered(db, user_id, sender)
    release_connection(db)  # before the message is read
    return shown


@mail_router.get("/messages/{ref}/html", response_class=Response)
@open_to_tokens("mail_read")
def message_html(
    ref: Ref,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    remote: Remote = False,
    dark: bool = False,
) -> Response:
    """A standalone document for the client's sandboxed iframe, not JSON. Served as a document
    (not ``srcdoc``) so that it carries its own CSP rather than the SPA's. ``dark``: the
    message adapted to a dark theme, its original colours one fragment away
    (``html_document``)."""
    user_id, direct = user.id, not user.image_proxy
    shown = shows_remote(ctx, db, user_id, ref, remote)
    safe = service.message_html(
        ctx,
        user_id,
        ref,
        remote=shown,
        direct=direct,
        held=remote == "held",
        via=ctx.origin.via,
    )
    return Response(
        content=html_document(
            safe.html,
            dark=dark,
            sets_colours=safe.sets_colours,
            layout_width=safe.layout_width,
        ),
        media_type="text/html; charset=utf-8",
        headers=html_headers(remote=shown, direct=direct),
    )


@mail_router.get("/messages/{ref}/html/check", status_code=204, response_class=Response)
@open_to_tokens("mail_read")
def message_html_check(
    ref: Ref, ctx: Context, db: DbSession, user: CurrentUser, remote: Remote = False
) -> Response:
    """204 when ``/html`` would answer the document, else its refusal, as JSON: the client asks
    this before it frames the document, so that a refusal is its own words, never the frame's.
    The view is kept (``service.message_html``), so the document then costs no second read.
    ``remote=held`` is refused when Mailroom no longer has every image: the client then says
    they are blocked."""
    user_id, direct = user.id, not user.image_proxy
    shown = shows_remote(ctx, db, user_id, ref, remote)
    if remote == "held" and not shown:
        raise refused(409, "images_not_held", "Mailroom does not have all of its remote images.")
    service.message_html(
        ctx,
        user_id,
        ref,
        remote=shown,
        direct=direct,
        held=remote == "held",
        via=ctx.origin.via,
    )
    return Response(status_code=204)


def served_type(kind: str) -> str:
    """The type a download is served as: displayed images and plain-text kinds as they are
    (mailroom-core's ``content_type`` checked the images' bytes), anything else, HTML and SVG
    above all, as a plain file."""
    if kind in DISPLAYED_IMAGES or kind in _SERVED_TEXT:
        return kind
    return "application/octet-stream"


def download_name(name: str | None, fallback: str) -> str:
    """The sender's file name (or a subject) without control or invisible characters and path
    separators, bounded; ``fallback`` when nothing is left."""
    cleaned = "".join(
        "_" if ch in "/\\" else ch
        for ch in unicodedata.normalize("NFC", name or "")
        if not unicodedata.category(ch).startswith("C")
    )
    cleaned = cleaned.strip(" .")[:_MAX_FILENAME].strip()
    return cleaned or fallback


@mail_router.get("/messages/{ref}/parts/{part}", response_class=Response)
@open_to_tokens("mail_read")
def message_part(
    ref: Ref,
    part: Annotated[str, Path(pattern=_PART, max_length=64)],
    ctx: Context,
    user: CurrentUser,
) -> Response:
    """One attachment, inline part or the calendar part, transfer encoding decoded, as a
    download."""
    attachment = service.attachment(ctx, user.id, ref, part, via=ctx.origin.via)
    filename = quote(download_name(attachment.name, f"attachment-{part}"), safe="")
    return Response(
        content=attachment.data,
        media_type=served_type(attachment.type),
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
            "Content-Security-Policy": PART_CSP,
            **_PRIVATE,
        },
    )


@mail_router.get("/messages/{ref}/source", response_class=Response)
@open_to_tokens("mail_read")
def message_source(ref: Ref, ctx: Context, user: CurrentUser) -> Response:
    """The whole message as stored, as a ``.eml`` download named after its subject."""
    raw = service.message_source(ctx, user.id, ref, via=ctx.origin.via)
    filename = quote(f"{download_name(raw.subject, 'message')}.eml", safe="")
    return Response(
        content=raw.source,
        media_type="message/rfc822",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
            "Content-Security-Policy": PART_CSP,
            **_PRIVATE,
        },
    )


@mail_router.get("/messages/{ref}/print", response_class=Response)
def message_print(ref: Ref, ctx: Context, user: CurrentUser) -> Response:
    """A standalone page of the message for the browser's own print, opened in a tab of its
    own: it runs nothing and loads nothing remote."""
    page = printable_page(service.printable(ctx, user.id, ref))
    return Response(
        content=page,
        media_type="text/html; charset=utf-8",
        headers={
            "Content-Security-Policy": PRINT_CSP,
            "Referrer-Policy": "no-referrer",
            **_PRIVATE,
        },
    )


@mail_router.get("/messages/{ref}/filter-draft")
def filter_draft(ref: Ref, ctx: Context, user: CurrentUser) -> MessageDraft:
    """A filter the editor starts from, made from the message's List-Id and sender."""
    view, _ = service.read_headers(ctx, user.id, ref, event="mail_filter_draft_read")
    return message_draft(view)
