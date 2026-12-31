"""One message (`src/mcp/tools/read.ts` and `attachment.ts`): its view, one part's content,
its whole source, and its HTML made safe to show. Every fetch is `BODY.PEEK` under EXAMINE:
reading never sets `\\Seen`."""

import re
from dataclasses import dataclass
from datetime import UTC
from typing import TYPE_CHECKING, Final, Literal
from urllib.parse import unquote

from mailroom_core.mail._mime import addresses, aware_date, header_text, text_value
from mailroom_core.mail.content_type import content_type
from mailroom_core.mail.download import body_text, part_content
from mailroom_core.mail.errors import MailError
from mailroom_core.mail.identity import Addressed, sent_to
from mailroom_core.mail.invites import Invite, answering_identity, fetch_invite
from mailroom_core.mail.message_headers import (
    FETCH_ITEM,
    NOT_VERIFIED,
    Authentication,
    MessageHeaders,
    authentication,
    parse_headers,
)
from mailroom_core.mail.receipts import ReceiptRequest, receipt_request, receipts_asked_of
from mailroom_core.mail.ref import MessageRef, check_fresh, format_ref, parse_ref
from mailroom_core.mail.selected import (
    fetch_envelopes,
    fetch_source,
    fetched_handled,
    fetched_tags,
    label_items,
)
from mailroom_core.mail.structure import InlinePart, MimePart, Structure, analyse_structure
from mailroom_core.mail.tags import named_tags
from mailroom_core.render import (
    Address,
    HeaderView,
    Lookalike,
    Marker,
    PartInfo,
    RenderedBody,
    SafeHtml,
    default_marker,
    format_size,
    lookalike,
    outgoing_html,
    render_body,
    safe_html,
    sender_mismatch,
)
from mailroom_core.render._html_policy import RASTER_TYPES

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from datetime import datetime

    from imapclient import IMAPClient

    from mailroom_core.config import AccountConfig
    from mailroom_core.mail.imap import MailboxContext, MailConnections
    from mailroom_core.mail.recipients import Mailbox
    from mailroom_core.render import RemoteImage

MAX_BODY_BYTES: Final = 5 * 1024 * 1024
"""A body part bigger than this is cut before rendering; no reader would get past it."""
MAX_CHECKED_SENDERS: Final = 10
"""The From addresses whose domains are set against the known ones."""
_PART: Final = re.compile(r"[0-9]+(?:\.[0-9]+)*", re.ASCII)
_CID: Final = re.compile(r"""cid:([^"'\s>)]+)""", re.IGNORECASE)


def _message(ref: str | MessageRef) -> MessageRef:
    return parse_ref(ref) if isinstance(ref, str) else ref


def fetch_structure(
    context: MailboxContext, uid: int, items: list[str]
) -> tuple[dict[bytes, object], Structure]:
    """The message's BODYSTRUCTURE analysed, with the other `items` fetched alongside it.

    A structure the connections keep (`MailboxContext.structures`) is not fetched again; with
    no other `items` there is then no FETCH at all, and a message gone meanwhile is found by
    the part fetch that follows (`not_found`)."""
    key = (context.account, context.path, context.uid_validity, uid)
    kept = None if context.structures is None else context.structures.get(key)
    if kept is not None:
        if not items:
            return {}, kept
        data = context.client.fetch([uid], items).get(uid)
        if data is None:
            raise MailError("not_found")
        return data, kept
    data = context.client.fetch([uid], ["BODYSTRUCTURE", *items]).get(uid)
    if data is None:
        raise MailError("not_found")
    body = data.get(b"BODYSTRUCTURE")
    if not isinstance(body, tuple | list):
        raise MailError("not_found")
    structure = analyse_structure(body)
    if context.structures is not None:
        context.structures.put(key, structure)
    return data, structure


def fetched_headers(data: Mapping[bytes, object]) -> bytes:
    """The header block of a `BODY.PEEK[HEADER.FIELDS (…)]` fetched with a message; empty when
    the server sent none."""
    return next(
        (
            value
            for key, value in data.items()
            if isinstance(key, bytes)
            and key.startswith(b"BODY[HEADER.FIELDS")
            and isinstance(value, bytes)
        ),
        b"",
    )


@dataclass(frozen=True, slots=True)
class MessageView:
    """A message as `read` shows it. Header text is decoded and flattened, but still the
    sender's words: escape it, or put it in the envelope."""

    ref: str
    account: int
    folder: str
    uid: int
    sender: tuple[Address, ...]
    to: tuple[Address, ...]
    cc: tuple[Address, ...]
    reply_to: tuple[Address, ...]
    date: datetime | None
    """The Date header, with its own offset; else the arrival time, in UTC."""
    subject: str
    """`""` when absent."""
    message_id: str | None
    flags: frozenset[str]
    handled: bool
    """Marked Handled, as its account keeps it."""
    tags: tuple[str, ...]
    """The keywords of the user's tags it holds, in their order."""
    size: int
    body: RenderedBody | None
    """The body part (text/plain, else HTML as text) rendered and windowed; None when the
    message has no text body."""
    body_format: Literal["text", "html"] | None
    has_html: bool
    """The message has an HTML body: `html_view` shows it."""
    remote_images: int | None
    """The remote images that HTML asks for (`SafeHtml.remote_images`): 0 without HTML; None
    unless the read asked for `remote_check`."""
    loadable_remote_images: int | None
    """Of those, the ones `html_view(remote=True)` shows (`SafeHtml.loadable_remote_images`)."""
    html_view: SafeHtml | None
    """The HTML body as `html_view(remote=False)` makes it, when the read asked for
    `remote_check` with `inline_bytes`; else None, as without HTML."""
    attachments: tuple[PartInfo, ...]
    """Sizes are decoded sizes, estimated (`MimePart.decoded_size`)."""
    inline_parts: tuple[PartInfo, ...]
    """What the HTML shows in place (`Structure.inline_parts`): not attachments."""
    calendar: PartInfo | None
    invite: Invite | None
    """The invitation in that part, or in an attached .ics file (`mail.invites`)."""
    answers_invite: Mailbox | None
    """The account's identity an answer to it would go from (`invites.answering_identity`); None
    without one that takes an answer, or when the read was not given the `account`."""
    receipt: ReceiptRequest | None
    """The read receipt it asks for (`receipts.receipt_request`); None too when the read was not
    given the `account`."""
    receipts_asked_of: tuple[str, ...] | None
    """The addresses the account's own message asks for a read receipt, Bcc included
    (`receipts.receipts_asked_of`); None when it asks none, or without the `account`."""
    headers: MessageHeaders
    """List links, authentication results and delivery addresses, parsed from at most
    `message_headers.MAX_BYTES` of those fields: unverified until a host checks them."""
    raw_headers: str | None
    """The header section as received, when asked for."""
    bcc: tuple[Address, ...] = ()
    """Kept in the user's own drafts and Sent copies; on a received message, which has none as a
    rule, its sender's word."""
    sender_mismatch: bool = False
    """A From display name names another address or domain (`render.sender_mismatch`)."""
    lookalike: Lookalike | None = None
    """The first From domain that looks like a well-known site's or one of the reader's
    `known_domains`, and which (`render.lookalike`)."""
    sent_to: str | None = None
    """The account's identity the message arrived at (`identity.sent_to`)."""
    authentication: Authentication = NOT_VERIFIED
    """The account's own authentication server's verdict (`message_headers.authentication`)."""

    def header_view(self, tag_names: Mapping[str, str] | None = None) -> HeaderView:
        """The header fields a read shows, its tags named by `tag_names` (keyword in lower case
        → name)."""
        return HeaderView(
            sender=self.sender,
            to=self.to,
            cc=self.cc,
            date=self.date,
            subject=self.subject or None,
            attachments=self.attachments,
            calendar=self.calendar,
            tags=named_tags(self.tags, tag_names),
            reply_to=self.reply_to,
            folder=self.folder,
            flags=self.flags,
            handled=self.handled,
            inline=self.inline_parts,
            bcc=self.bcc,
        )


def _html(client: IMAPClient, uid: int, structure: Structure) -> str | None:
    if structure.html is None:
        return None
    data = part_content(client, uid, structure.html, MAX_BODY_BYTES)
    return body_text(data, structure.html, complete=len(data) < MAX_BODY_BYTES)


def read_message(
    connections: MailConnections,
    ref: str | MessageRef,
    *,
    offset: int = 0,
    include_quoted: bool = False,
    body_chars: int = 6000,
    raw_headers: bool = False,
    remote_check: bool = False,
    inline_bytes: int | None = None,
    marker: Marker | None = default_marker,
    account: AccountConfig | None = None,
    known_domains: Sequence[str] = (),
) -> MessageView:
    """One message: headers, attachment list, and one window of `body_chars` (UTF-16 units) of
    its body from `offset`, quoted history and signatures collapsed unless `include_quoted`
    (`marker` as for `render_body`). `remote_check` counts the remote images the HTML asks for,
    which costs a sanitising pass over it and, when the HTML is not the body shown, its
    download: off by default, as the TypeScript's read does neither. With `inline_bytes` too,
    that pass is `html_view(remote=False, max_inline_bytes=inline_bytes)`'s, its `cid:` images
    downloaded, and the view keeps it (`MessageView.html_view`), for a host that shows the HTML
    next without reading it again. `account`, the message's
    account, gives the identity it was sent to and the authentication server whose verdict
    counts; without it, neither. `known_domains`, the reader's own and those they wrote to, are
    what a From domain is set against beside the well-known sites (`render.lookalike`, which gives
    their order). Rendering costs about a second per megabyte of HTML: call it
    from a worker thread, as every call here."""
    message = _message(ref)
    if offset < 0:
        raise MailError("invalid_argument", "offset must be at least 0.")
    if body_chars < 1:
        raise MailError("invalid_argument", "body_chars must be at least 1.")

    def run(context: MailboxContext) -> MessageView:
        check_fresh(message, context.uid_validity)
        client = context.client
        items = ["ENVELOPE", "FLAGS", "INTERNALDATE", "RFC822.SIZE", FETCH_ITEM]
        items += label_items(context)
        if raw_headers:
            items.append("BODY.PEEK[HEADER]")
        data, structure = fetch_structure(context, message.uid, items)
        envelope = data.get(b"ENVELOPE")
        body: RenderedBody | None = None
        html: str | None = None
        fmt = structure.body_format
        if structure.body is not None and fmt is not None:
            content = part_content(client, message.uid, structure.body, MAX_BODY_BYTES)
            text = body_text(content, structure.body, complete=len(content) < MAX_BODY_BYTES)
            if fmt == "html":
                html = text
            body = render_body(
                text,
                fmt,
                include_quoted=include_quoted,
                offset=offset,
                max_chars=body_chars,
                marker=marker,
            )
        remote_images: int | None = None
        loadable_remote_images: int | None = None
        shown: SafeHtml | None = None
        if remote_check:
            if html is None:
                html = _html(client, message.uid, structure)
            remote_images = loadable_remote_images = 0
            if html is not None:
                if inline_bytes is None:
                    checked = safe_html(html, inline_images={}, remote=False, max_inline_bytes=0)
                else:
                    checked = shown = _safe_view(
                        client, message.uid, structure, html, remote=False, budget=inline_bytes
                    )
                remote_images = checked.remote_images
                loadable_remote_images = checked.loadable_remote_images
        header = data.get(b"BODY[HEADER]")
        flags = data.get(b"FLAGS")
        size = data.get(b"RFC822.SIZE")
        own = getattr(envelope, "message_id", None)
        sender = addresses(getattr(envelope, "from_", None))
        to = addresses(getattr(envelope, "to", None))
        cc = addresses(getattr(envelope, "cc", None))
        bcc = addresses(getattr(envelope, "bcc", None))
        headers = parse_headers(fetched_headers(data))
        addressed = Addressed(
            to=tuple(a.address for a in to if a.address),
            cc=tuple(a.address for a in cc if a.address),
            delivered=headers.delivered_to,
        )
        arrived = None if account is None else sent_to(account, addressed)
        invite = fetch_invite(client, message.uid, structure)
        message_id = None if own is None else header_text(own) or None
        flag_names = frozenset(
            text_value(f) for f in (flags if isinstance(flags, tuple | list) else ())
        )
        received = aware_date(data.get(b"INTERNALDATE"))
        return MessageView(
            ref=format_ref(message),
            account=message.account,
            folder=message.folder,
            uid=message.uid,
            sender=sender,
            to=to,
            cc=cc,
            reply_to=addresses(getattr(envelope, "reply_to", None)),
            date=aware_date(getattr(envelope, "date", None))
            # In UTC: its offset is the server's, not the sender's.
            or (None if received is None else received.astimezone(UTC)),
            subject=header_text(getattr(envelope, "subject", None)),
            message_id=message_id,
            flags=flag_names,
            handled=fetched_handled(context, data),
            tags=fetched_tags(context, data),
            size=size if isinstance(size, int) else 0,
            body=body,
            body_format=fmt,
            has_html=structure.html is not None,
            remote_images=remote_images,
            loadable_remote_images=loadable_remote_images,
            html_view=shown,
            attachments=structure.attachments,
            inline_parts=structure.inline_parts,
            calendar=structure.calendar,
            invite=invite,
            answers_invite=None
            if account is None or invite is None
            else answering_identity(account, invite, addressed),
            receipt=None
            if account is None
            else receipt_request(
                account,
                headers,
                structure,
                addressed,
                senders=[a.address for a in sender if a.address],
                message_id=message_id,
                flags=flag_names,
            ),
            receipts_asked_of=None
            if account is None
            else receipts_asked_of(
                account,
                headers,
                senders=[a.address for a in sender if a.address],
                recipients=[a.address for a in (*to, *cc, *bcc) if a.address],
                flags=flag_names,
            ),
            headers=headers,
            raw_headers=(text_value(header) if raw_headers and isinstance(header, bytes) else None),
            bcc=bcc,
            sender_mismatch=any(sender_mismatch(a.name, a.address) for a in sender),
            lookalike=next(
                (
                    found
                    for a in sender[:MAX_CHECKED_SENDERS]
                    if (found := lookalike(a.address, known_domains))
                ),
                None,
            ),
            sent_to=None if arrived is None else arrived.address,
            authentication=authentication(
                headers,
                tuple(a.address or "" for a in sender),
                None if account is None else account.authserv_id,
            ),
        )

    return connections.with_mailbox(message.account, message.folder, True, run)


@dataclass(frozen=True, slots=True)
class MessageHtml:
    """A message's HTML body as `outgoing_html` leaves it. Still the sender's words."""

    html: str
    inline: tuple[InlinePart, ...]
    """The parts it shows in place, by the Content-ID its images name."""
    complete: bool
    """False when it was cut at `MAX_BODY_BYTES`."""


def read_html(connections: MailConnections, ref: MessageRef) -> MessageHtml | None:
    """The message's HTML body sanitised as HTML to send, its images only `cid:` references: what
    a model may read or write anew, unlike `html_view`, which is for showing. None without one."""

    def run(context: MailboxContext) -> MessageHtml | None:
        check_fresh(ref, context.uid_validity)
        _data, structure = fetch_structure(context, ref.uid, [])
        if structure.html is None:
            return None
        data = part_content(context.client, ref.uid, structure.html, MAX_BODY_BYTES)
        complete = len(data) < MAX_BODY_BYTES
        kept = outgoing_html(
            body_text(data, structure.html, complete=complete),
            content_ids=[part.content_id for part in structure.inline],
            data_images=False,
            signature_mark=False,
        )
        shown = tuple(part for part in structure.inline if part.content_id in kept.content_ids)
        return MessageHtml(kept.html, shown, complete)

    return connections.with_mailbox(ref.account, ref.folder, True, run)


@dataclass(frozen=True, slots=True)
class Attachment:
    """One attachment's content, transfer encoding decoded."""

    part: str
    name: str | None
    """The sender's file name, decoded but not cleaned."""
    declared_type: str
    """The type the sender declared, lowercase."""
    type: str
    """The type to serve it as: `content_type`, the bytes' signature first."""
    data: bytes
    encoded_size: int
    """As BODYSTRUCTURE reported it: what was transferred, not the size to show."""

    @property
    def size(self) -> int:
        """The decoded size, exact: the one to show (listings show its estimate)."""
        return len(self.data)


def _check_part(part: str) -> None:
    if not _PART.fullmatch(part):
        raise MailError("invalid_argument", 'A part number is like "2" or "1.2".')


def clearly_over(part: MimePart, max_bytes: int) -> bool:
    """Whether the part can be refused before any download: base64 lines shorter than 76
    characters make the estimate up to 1% high. Quoted-printable has no estimate."""
    margin = max_bytes + max_bytes // 50 + 4
    return part.encoding != "quoted-printable" and part.decoded_size > margin


def read_attachment(
    connections: MailConnections, ref: str | MessageRef, part: str, *, max_bytes: int
) -> Attachment:
    """An attachment or the calendar part of a message, at most `max_bytes` (`too_large`
    beyond); `not_found` for any other part, the body included."""
    message = _message(ref)
    _check_part(part)

    def run(context: MailboxContext) -> Attachment:
        check_fresh(message, context.uid_validity)
        _data, structure = fetch_structure(context, message.uid, [])
        info = next((p for p in structure.downloadable if p.part == part), None)
        leaf = structure.parts.get(part)
        if info is None or leaf is None:
            raise MailError("not_found", "That part is not an attachment of this message.")
        too_large = MailError(
            "too_large",
            f"The attachment exceeds the {format_size(max_bytes)} limit "
            f"(about {format_size(leaf.decoded_size)}).",
        )
        if clearly_over(leaf, max_bytes):
            raise too_large
        # One byte over the cap is enough to know it is too large.
        data = part_content(context.client, message.uid, leaf, max_bytes + 1)
        if len(data) > max_bytes:
            raise too_large
        return Attachment(
            part=part,
            name=info.name,
            declared_type=info.type,
            type=content_type(data, info.type, info.name),
            data=data,
            encoded_size=leaf.size,
        )

    return connections.with_mailbox(message.account, message.folder, True, run)


@dataclass(frozen=True, slots=True)
class RawMessage:
    """A message's whole source as stored, and its subject."""

    source: bytes
    """The sender's bytes."""
    subject: str
    """Decoded and flattened but still the sender's words; `""` when absent."""


def read_source(
    connections: MailConnections, ref: str | MessageRef, *, max_bytes: int
) -> RawMessage:
    """The message's whole source, at most `max_bytes` (`too_large` beyond, never cut), with
    its subject to name it by."""
    message = _message(ref)

    def run(context: MailboxContext) -> RawMessage:
        check_fresh(message, context.uid_validity)
        try:
            source = fetch_source(context, message.uid, max_bytes).source
        except MailError as error:
            if error.code != "too_large":
                raise
            raise MailError(
                "too_large", f"The message exceeds the {format_size(max_bytes)} limit."
            ) from None
        envelope = fetch_envelopes(context, [message.uid]).get(message.uid)
        return RawMessage(source=source, subject=header_text(getattr(envelope, "subject", None)))

    return connections.with_mailbox(message.account, message.folder, True, run)


_GENERIC_TYPES: Final = frozenset({"application/octet-stream", "application/unknown", "/"})


def _maybe_raster(declared: str) -> bool:
    """Whether a part declared `declared` may be a raster image: a raster type, any other image
    type but SVG (a mislabelled JPEG, say), or a generic type."""
    if declared in RASTER_TYPES or declared in _GENERIC_TYPES:
        return True
    return declared.startswith("image/") and declared != "image/svg+xml"


def html_view(
    connections: MailConnections,
    ref: str | MessageRef,
    *,
    remote: bool,
    max_inline_bytes: int,
    remote_image: RemoteImage | None = None,
) -> SafeHtml:
    """The message's HTML body sanitised for display (`render.safe_html`), its `cid:` images
    inlined up to `max_inline_bytes` in total, its remote ones, with `remote`, as `remote_image`
    makes them; `not_found` when it has no HTML body. Only raster parts the HTML refers to are
    downloaded."""
    message = _message(ref)

    def run(context: MailboxContext) -> SafeHtml:
        check_fresh(message, context.uid_validity)
        client = context.client
        _data, structure = fetch_structure(context, message.uid, [])
        html = _html(client, message.uid, structure)
        if html is None:
            raise MailError("not_found", "This message has no HTML body.")
        return _safe_view(
            client,
            message.uid,
            structure,
            html,
            remote=remote,
            budget=max_inline_bytes,
            remote_image=remote_image,
        )

    return connections.with_mailbox(message.account, message.folder, True, run)


def _safe_view(
    client: IMAPClient,
    uid: int,
    structure: Structure,
    html: str,
    *,
    remote: bool,
    budget: int,
    remote_image: RemoteImage | None = None,
) -> SafeHtml:
    """`html` sanitised with the raster parts it refers to by `cid:` inlined, up to `budget`
    bytes in total."""
    wanted = {
        unquote(match.group(1)).strip().removeprefix("<").removesuffix(">")
        for match in _CID.finditer(html)
    }
    images: dict[str, tuple[str, bytes]] = {}
    left = budget
    for leaf in structure.parts.values():
        if leaf.content_id is None or leaf.content_id not in wanted:
            continue
        if not _maybe_raster(leaf.type) or leaf.content_id in images:
            continue
        # Nothing downloaded that the budget cannot hold (the estimate errs at most 1%).
        if leaf.decoded_size > left + left // 50 + 4:
            continue
        data = part_content(client, uid, leaf, left + 1)
        # Typed by its bytes: mailers often declare inline images octet-stream.
        kind = content_type(data, leaf.type, leaf.name)
        if len(data) <= left and kind in RASTER_TYPES:
            images[leaf.content_id] = (kind, data)
            left -= len(data)
    return safe_html(
        html,
        inline_images=images,
        remote=remote,
        max_inline_bytes=budget,
        remote_image=remote_image,
    )
