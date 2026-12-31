"""Drafts in the account's `\\Drafts` folder (`src/mail/drafts.ts`, and the saving of
`src/mcp/tools/drafts.ts`).

An IMAP message cannot be edited, so a save is `check_removable`, APPEND, then removing the old
version, in that order: whatever fails, the last good draft is still there. A draft mailroom wrote
is expunged by its UID alone (docs/core.md, *Safety*); any other goes to Trash.
"""

import re
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Final

from mailroom_core.mail._mime import header_text, header_values, text_value
from mailroom_core.mail.attachments import attachments_from
from mailroom_core.mail.audit import (
    Note,
    Removal,
    audit_result,
    message_item,
    outgoing_item,
)
from mailroom_core.mail.compose import (
    DRAFT_HEADER,
    RECEIPT_HEADER,
    compose,
    draft_answers,
    draft_designed,
    draft_forwards,
    is_own_draft,
    new_message_id,
)
from mailroom_core.mail.download import body_text, part_content
from mailroom_core.mail.errors import MailError, mail_error
from mailroom_core.mail.index import gmail_uid
from mailroom_core.mail.organize import trash_messages
from mailroom_core.mail.outgoing import (
    MAX_HTML_BYTES,
    attachment_cap,
    check_sendable,
    check_uploads,
)
from mailroom_core.mail.read import fetch_structure, fetched_headers
from mailroom_core.mail.recipients import envelope_mailboxes
from mailroom_core.mail.ref import MessageRef, check_fresh, format_ref
from mailroom_core.mail.reply import references_in
from mailroom_core.mail.selected import (
    abandon_read_back,
    append_raw,
    delete_uids,
    fetch_source,
    message_id_uids,
    search_uids,
)
from mailroom_core.render import (
    html_images,
    html_to_text,
    loses_look,
    outgoing_html,
    unsafe_parts,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Sequence

    from mailroom_core.config import AccountConfig, Limits
    from mailroom_core.mail.attachments import AttachmentSource
    from mailroom_core.mail.audit import AuditFile
    from mailroom_core.mail.compose import Composed, MessageInput
    from mailroom_core.mail.imap import MailboxContext, MailConnections
    from mailroom_core.mail.recipients import Mailbox
    from mailroom_core.mail.structure import InlinePart, Structure
    from mailroom_core.render import OutgoingHtml, PartInfo

MAX_DRAFT_BYTES: Final = 2 * 1024 * 1024
"""Of a plain-text draft's text, when read back; a longer one reads as `lossy`."""
MAX_DRAFT_HTML_BYTES: Final = 2 * MAX_HTML_BYTES
"""Of an HTML draft's HTML, and of the text derived from it, when read back: twice the
longest HTML `check_fields` admits, room for the entities sanitising writes out (`&lt;` for a
stray `<`), so that one reads back whole."""
DRAFT_FLAGS: Final = ("\\Draft", "\\Seen")
_MARK: Final = f"BODY.PEEK[HEADER.FIELDS ({DRAFT_HEADER.upper()})]"
_DRAFTS_READ: Final = 200
"""How many of the newest drafts `find_drafts` reads whatever the search finds."""
_SHOWN: Final = frozenset({"styles", "images", "data", "remote", "forms"})
"""Of the kinds `unsafe_parts` finds, those a reader would miss."""
_COMPOSE_ID: Final = re.compile(r"[A-Za-z0-9_-]{1,64}")
"""A client's UUID, or what `new_message_id` makes up: nothing a search needs to quote."""
_OWN_ID: Final = re.compile(r"<([A-Za-z0-9_-]{1,64})@[^<>]+>")
_HTML_SOURCE: Final = 2 * 4 * MAX_DRAFT_HTML_BYTES
"""Of a stored HTML draft beyond its attachments: its HTML and the text derived from it, each read
back up to `MAX_DRAFT_HTML_BYTES`, which quoted-printable and its soft line breaks grow up to 3.1
times. The images pasted into it were among the HTML's bytes."""


def draft_source_cap(limits: Limits) -> int:
    """How big a stored draft may be: its attachments up to their cap (its HTML's inline parts
    included), which base64 and its line breaks grow by 37%, and its text or HTML."""
    return attachment_cap(limits) * 3 // 2 + MAX_DRAFT_BYTES + _HTML_SOURCE


@dataclass(frozen=True, slots=True, kw_only=True)
class Draft:
    """A draft as a composer or an update starts from it. All of it is the writer's text."""

    ref: MessageRef
    own: bool
    """Written by mailroom: it carries `DRAFT_HEADER`."""
    message_id: str | None = None
    compose_id: str | None = None
    """What its Message-ID was built on; None unless `own`."""
    sender: tuple[Mailbox, ...] = ()
    to: tuple[Mailbox, ...] = ()
    cc: tuple[Mailbox, ...] = ()
    bcc: tuple[Mailbox, ...] = ()
    subject: str = ""
    in_reply_to: str | None = None
    references: tuple[str, ...] = ()
    answers: MessageRef | None = None
    """The message a send is to mark `\\Answered`, in this draft's account or another: the header is
    only as trustworthy as whoever wrote the draft, so a host checks that the account is the
    caller's before acting on it."""
    forwards: MessageRef | None = None
    """The message a send is to mark `FORWARDED`, the same way."""
    asks_receipt: bool = False
    """It asks for a read receipt, whoever wrote it: a save sends that to its own identity."""
    text: str = ""
    html: str | None = None
    """Its HTML, sanitised as a send would (`render.outgoing_html`), its images naming `inline` by
    `cid:`; None on a plain-text draft, and on one written elsewhere with more than a save takes."""
    inline: tuple[InlinePart, ...] = ()
    """The parts that HTML shows in place, which a save keeps as inline `AttachmentSource`s."""
    lossy: bool = False
    """What is read is not all of it: it had an invite with no name, style sheets, images or forms
    another client wrote, which a save would not keep, or more text or HTML than is read."""
    designed: bool = False
    """Imported as built (`mail.designed`): it is sent as it is stored, never saved again."""
    attachments: tuple[PartInfo, ...] = ()


@dataclass(frozen=True, slots=True, kw_only=True)
class SavedDraft:
    """A save that went through: from here on, the message is in `folder`."""

    ref: MessageRef | None
    """None when it could not be read back: it is saved all the same, `find_drafts` finds it, and
    the version it was to replace is still there."""
    folder: str
    message_id: str
    parts: tuple[PartInfo, ...]
    """Its attachments, as a read lists them; empty when `ref` is None."""
    inline: tuple[InlinePart, ...] = ()
    """The parts its HTML shows in place; empty when `ref` is None."""
    replaced: Removal | None
    """What became of the old version; `failed` when it is still there, None when there was none
    or it was left in place because `ref` is None."""
    autosave: bool
    """False without UIDPLUS, where every replaced version lands in Trash: save only on request."""


def _structure_if(context: MailboxContext, uid: int, message_id: str) -> Structure | None:
    """The message's structure, if `uid` is there and carries `message_id`."""
    try:
        data, structure = fetch_structure(context, uid, ["ENVELOPE"])
    except MailError:
        return None
    found = getattr(data.get(b"ENVELOPE"), "message_id", None)
    return structure if text_value(found) == message_id else None


def _read_back(
    context: MailboxContext, appended: int | None, first: int, message_id: str
) -> tuple[int, Structure] | None:
    """Where the APPEND put the message: the UID APPENDUID gave when it checks out, else the
    newest message from `first` on carrying its Message-ID (`message_id_uids`). `first`, the
    UIDNEXT from before the APPEND, rules out the older versions sharing its Message-ID: taking
    one of them for the new message would remove it as "the old version", with the ref of what
    is gone."""
    client = context.client
    # RFC 3501, 6.3.11: the new message need not be in view until a NOOP.
    client.noop()
    if appended is not None:
        structure = _structure_if(context, appended, message_id)
        if structure is not None:
            return appended, structure
    newest = max(message_id_uids(context, message_id, since_uid=first), default=None)
    if newest is None:
        return None
    structure = _structure_if(context, newest, message_id)
    return None if structure is None else (newest, structure)


def _append(
    connections: MailConnections,
    account: int,
    folder: str,
    raw: bytes,
    flags: Sequence[str],
    message_id: str,
) -> tuple[MessageRef, Structure] | None:
    def run(context: MailboxContext) -> tuple[MessageRef, Structure] | None:
        first = context.uid_next or 0
        appended = append_raw(context, raw, flags)
        try:
            located = _read_back(context, appended, first, message_id)
        except Exception as error:
            abandon_read_back(context, error)  # logged; the message is saved
            return None
        if located is None:
            return None
        uid, structure = located
        return MessageRef(account, folder, context.uid_validity, uid), structure

    # Read-write: Dovecot drops the flags of a message appended to a folder the same connection
    # has open read-only, as after a listing.
    return connections.with_mailbox(account, folder, False, run)


def append_message(
    connections: MailConnections,
    account: int,
    folder: str,
    raw: bytes,
    flags: Sequence[str],
    message_id: str,
) -> MessageRef | None:
    """APPENDs a message to `folder` with `flags`, holding the folder selected read-write. The
    ref comes from APPENDUID, checked against `message_id`, else from a search by it. None when
    neither finds it, or the read-back fails: the message is saved all the same. Never retried:
    an error means it may or may not be there."""
    located = _append(connections, account, folder, raw, flags, message_id)
    return None if located is None else located[0]


def check_in_drafts(connections: MailConnections, ref: MessageRef) -> None:
    """Refuses a ref outside the account's Drafts folder: nothing here touches anything else."""
    if ref.folder != connections.special_folder(ref.account, "drafts").path:
        raise MailError("invalid_argument", "That message is not in Drafts.")


def draft_source(connections: MailConnections, ref: MessageRef, max_bytes: int) -> bytes:
    """A draft exactly as stored, found as `read_draft` finds it, for sending it: `too_large` over
    `max_bytes` rather than cut, since a truncated message must never go out."""
    ref = drafts_copy(connections, ref)

    def run(context: MailboxContext) -> bytes:
        check_fresh(ref, context.uid_validity)
        try:
            return fetch_source(context, ref.uid, max_bytes).source
        except MailError as error:
            if error.code == "too_large":
                raise MailError(
                    "too_large", "The draft is over the attachment size limit."
                ) from None
            raise

    return connections.with_mailbox(ref.account, ref.folder, True, run)


def drafts_copy(connections: MailConnections, ref: MessageRef) -> MessageRef:
    """`ref` itself in the account's Drafts folder; on Gmail, a draft named in All Mail (as the
    index knows every message) found again in Drafts by its Gmail id, so that it can be edited
    and sent. `invalid_argument` for anything else, a message of All Mail that is no draft
    included."""
    drafts = connections.special_folder(ref.account, "drafts").path
    if ref.folder == drafts:
        return ref

    def gmail_id(context: MailboxContext) -> int | None:
        if not context.gmail:
            return None
        check_fresh(ref, context.uid_validity)
        data = context.client.fetch([ref.uid], ["X-GM-MSGID"]).get(ref.uid)
        if data is None:
            raise MailError("not_found")
        found = data.get(b"X-GM-MSGID")
        return found if isinstance(found, int) else None

    def in_drafts(gmail: int) -> Callable[[MailboxContext], MessageRef | None]:
        def run(context: MailboxContext) -> MessageRef | None:
            uid = gmail_uid(context, gmail)
            if uid is None:
                return None
            return MessageRef(ref.account, drafts, context.uid_validity, uid)

        return run

    all_mail = next((f for f in connections.folders(ref.account) if f.role == "all"), None)
    if all_mail is not None and ref.folder == all_mail.path:
        gmail = connections.with_mailbox(ref.account, ref.folder, True, gmail_id)
        if gmail is not None:
            copy = connections.with_mailbox(ref.account, drafts, True, in_drafts(gmail))
            if copy is not None:
                return copy
    raise MailError("invalid_argument", "That message is not in Drafts.")


def _loses(source: str, kept: OutgoingHtml) -> bool:
    """Whether `kept` lacks something that shows in another client's `source`: a style sheet, an
    image, a form, the look of the whole page."""
    return (
        not _SHOWN.isdisjoint(unsafe_parts(source))
        or not html_images(source).content_ids <= kept.content_ids
        or loses_look(source)
    )


def _more_text(structure: Structure) -> bool:
    """Whether the text goes on in parts a save would keep as attachments, as after an attachment
    in the middle of it."""
    others = (structure.parts[info.part] for info in structure.attachments)
    return any(
        part.type.startswith("text/") and part.name is None and part.disposition != "attachment"
        for part in others
    )


def read_draft(connections: MailConnections, ref: MessageRef) -> Draft:
    """Reads a draft back under EXAMINE: one named in Gmail's All Mail is read in Drafts
    (`drafts_copy`), so the ref it answers is the one a save or a send then takes."""
    ref = drafts_copy(connections, ref)

    def run(context: MailboxContext) -> Draft:
        check_fresh(ref, context.uid_validity)
        client = context.client
        names = " ".join(("REFERENCES", DRAFT_HEADER.upper(), RECEIPT_HEADER.upper()))
        fields = f"BODY.PEEK[HEADER.FIELDS ({names})]"
        data, structure = fetch_structure(context, ref.uid, ["ENVELOPE", fields])
        headers = fetched_headers(data)
        own = is_own_draft(headers)
        text = ""
        html: str | None = None
        # Another client's text and HTML that follow each other: only the text is read.
        source_part = None if structure.split and not own else structure.html
        inline = () if source_part is None else structure.inline
        lossy = (structure.calendar is not None and structure.calendar.name is None) or (
            not own and (structure.split or _more_text(structure))
        )
        cap = MAX_DRAFT_BYTES if source_part is None else MAX_DRAFT_HTML_BYTES
        fmt = structure.body_format
        if structure.body is not None and fmt is not None:
            content = part_content(client, ref.uid, structure.body, cap)
            complete = len(content) < cap
            lossy = lossy or not complete
            text = body_text(content, structure.body, complete=complete)
            if fmt == "html":
                text = html_to_text(text, False).text
        if source_part is not None:
            content = part_content(client, ref.uid, source_part, cap)
            complete = len(content) < cap
            source = body_text(content, source_part, complete=complete)
            kept = outgoing_html(
                source,
                content_ids=[part.content_id for part in inline],
                data_images=False,
                signature_mark=own,
            )
            html = kept.html
            lossy = lossy or not complete or (not own and _loses(source, kept))
            if not own:
                inline = tuple(part for part in inline if part.content_id in kept.content_ids)
                if not complete or len(html.encode()) > MAX_HTML_BYTES:  # no save would take it
                    html, inline, lossy = None, (), True
        lossy = lossy or (not own and len(inline) < len(structure.inline_parts))
        envelope = data.get(b"ENVELOPE")
        message_id = getattr(envelope, "message_id", None)
        identifier = None if message_id is None else header_text(message_id) or None
        built_on = None if identifier is None or not own else _OWN_ID.fullmatch(identifier)
        in_reply_to = getattr(envelope, "in_reply_to", None)
        answers, forwards = draft_answers(headers), draft_forwards(headers)
        return Draft(
            ref=ref,
            own=own,
            message_id=identifier,
            compose_id=None if built_on is None else built_on.group(1),
            sender=envelope_mailboxes(getattr(envelope, "from_", None)),
            to=envelope_mailboxes(getattr(envelope, "to", None)),
            cc=envelope_mailboxes(getattr(envelope, "cc", None)),
            bcc=envelope_mailboxes(getattr(envelope, "bcc", None)),
            subject=header_text(getattr(envelope, "subject", None)),
            in_reply_to=None if in_reply_to is None else header_text(in_reply_to) or None,
            references=references_in(headers),
            answers=answers,
            forwards=forwards,
            asks_receipt=bool(header_values(headers, RECEIPT_HEADER)),
            text=text.replace("\r\n", "\n"),
            html=html,
            inline=inline,
            lossy=lossy,
            designed=draft_designed(headers) is not None,
            attachments=structure.carried,
        )

    return connections.with_mailbox(ref.account, ref.folder, True, run)


def _check_compose_id(compose_id: str) -> None:
    if not _COMPOSE_ID.fullmatch(compose_id):
        raise MailError("invalid_argument", "Not a compose id.")


def find_drafts(
    connections: MailConnections, account: int, compose_id: str
) -> tuple[MessageRef, ...]:
    """The versions of a draft in Drafts, newest first: those whose Message-ID was built on
    `compose_id`, whichever identity's domain it took. Finds a save whose answer was lost; it
    can miss one older than the newest 200 that a full-text index has not caught up
    with or leaves out (Mailu's Dovecot does not index Message-ID)."""
    _check_compose_id(compose_id)
    drafts = connections.special_folder(account, "drafts")

    def run(context: MailboxContext) -> tuple[MessageRef, ...]:
        client = context.client
        start = f"<{compose_id}@"
        # The header search finds older drafts where it works; the newest are read whatever
        # the search finds, as a server's index may never match a Message-ID.
        newest = sorted(search_uids(context, ["ALL"]))[-_DRAFTS_READ:]
        uids = sorted({*search_uids(context, ["HEADER", "Message-ID", start]), *newest})
        if not uids:
            return ()
        # A server's search may go by words, and match `<id-2@` for `<id@`: the ENVELOPE decides.
        fetched = client.fetch(uids, ["ENVELOPE"])
        return tuple(
            MessageRef(account, drafts.path, context.uid_validity, uid)
            for uid in sorted(fetched, reverse=True)
            if text_value(getattr(fetched[uid].get(b"ENVELOPE"), "message_id", None))
            .lower()
            .startswith(start.lower())
        )

    return connections.with_mailbox(account, drafts.path, True, run)


def check_removable(connections: MailConnections, ref: MessageRef) -> None:
    """Raises now what `remove_draft` would raise later, so a save never adds a new version it
    then cannot replace the old one with: a draft that is not expunged goes to Trash, which needs
    a Trash folder and MOVE or UIDPLUS."""
    check_in_drafts(connections, ref)

    def run(context: MailboxContext) -> bool:
        check_fresh(ref, context.uid_validity)
        client = context.client
        data = client.fetch([ref.uid], [_MARK]).get(ref.uid)
        if data is None:
            raise MailError("not_found")
        return is_own_draft(fetched_headers(data)) and client.has_capability("UIDPLUS")

    if connections.with_mailbox(ref.account, ref.folder, True, run):
        return
    connections.special_folder(ref.account, "trash")
    capabilities = connections.capabilities(ref.account)
    if not capabilities.move and not capabilities.uidplus:
        raise MailError("unsupported", "This server can only move mail by also deleting others.")


def remove_draft(connections: MailConnections, ref: MessageRef, note: Note) -> Removal:
    """Removes a draft, found as `read_draft` finds it, and notes it. One mailroom wrote is
    expunged by its UID alone, which leaves another message marked `\\Deleted` where it is and
    needs UIDPLUS; any other is moved to Trash. Returns which of the two it was; raises when it is
    still there, however that came about, having noted it as `removed="failed"`."""
    envelope: object = None

    def run(context: MailboxContext) -> bool:
        nonlocal envelope
        check_fresh(ref, context.uid_validity)
        client = context.client
        data = client.fetch([ref.uid], ["ENVELOPE", _MARK]).get(ref.uid)
        if data is None:
            raise MailError("not_found")
        if not is_own_draft(fetched_headers(data)) or not client.has_capability("UIDPLUS"):
            return False
        envelope = data.get(b"ENVELOPE")
        try:
            delete_uids(context, [ref.uid])
        except Exception as error:
            raise mail_error(error, ref.account) from None
        note(message_item(ref.account, ref.folder, ref.uid, envelope, "ok", removed="expunged"))
        return True

    try:
        ref = drafts_copy(connections, ref)
        if connections.with_mailbox(ref.account, ref.folder, False, run):
            return "expunged"
        result = trash_messages(connections, [format_ref(ref)], removed="trashed")
    except Exception as error:
        note(
            message_item(
                ref.account, ref.folder, ref.uid, envelope, audit_result(error), removed="failed"
            )
        )
        raise
    for item in result.items:
        note(item)
    for group in result.groups:
        if group.error is not None:
            raise group.error
    return "trashed"


def try_remove_draft(connections: MailConnections, ref: MessageRef, note: Note) -> Removal:
    """`remove_draft` where the work is already done, a save that went through or a message
    delivered, and whatever goes wrong here must not undo it: `failed` instead of raising."""
    try:
        return remove_draft(connections, ref, note)
    except Exception as error:
        mail_error(error, ref.account)  # logged; a MailError was noted, and needs no more
        return "failed"


def save_draft(
    connections: MailConnections,
    account: AccountConfig,
    message: MessageInput,
    *,
    cap: int,
    note: Note,
    compose_id: str | None = None,
    replaces: MessageRef | None = None,
    keep: Iterable[AttachmentSource] = (),
) -> SavedDraft:
    """Saves `message` in Drafts, as a new draft or as the next version of `replaces`, which may be
    in another account: the draft then moves to this one.

    `message.attachments` are new files, inline parts included; `keep` names parts of existing
    messages, the draft being replaced included (its inline parts as `inline` sources), and the
    two together stay under `cap`. `compose_id` keeps the Message-ID
    of every version the same; without it each save gets a new one. Anything that fails before
    the APPEND is answered, or the APPEND itself, raises with the old version untouched. After
    an APPEND error the message may be saved all the same: `find_drafts` tells. The old version
    goes only once the new one is confirmed, and failing to remove it does not fail the save.

    `replaces` is a ref in Drafts, as `Draft.ref` always is: nothing looks for it elsewhere here.
    A host has checked the caps of `check_fields`, the recipient count and the identity, and
    that every ref in `replaces`, `keep`, `message.answers` and `message.forwards` is the
    caller's. `send_disabled` when the account's `send_mode` is `off`.
    """
    check_sendable(account)
    if compose_id is not None:
        _check_compose_id(compose_id)
    uploads = [len(attachment.content) for attachment in message.attachments]
    check_uploads(uploads, cap)
    if replaces is not None:
        check_removable(connections, replaces)
    kept = attachments_from(connections, keep, cap, used=sum(uploads))
    draft = replace(message, draft=True, attachments=(*kept, *message.attachments))
    composed = compose(
        draft,
        None if compose_id is None else new_message_id(message.sender.address, compose_id),
    )
    return store_draft(connections, account.id, draft, composed, note=note, replaces=replaces)


def store_draft(
    connections: MailConnections,
    account: int,
    draft: MessageInput,
    composed: Composed,
    *,
    note: Note,
    replaces: MessageRef | None = None,
    attachments: int | None = None,
    files: tuple[AuditFile, ...] = (),
) -> SavedDraft:
    """APPENDs `composed`, the draft `draft` composed, to Drafts and removes `replaces` once it is
    confirmed: the end of a save, its checks done (`save_draft`), `check_removable` included.
    `attachments` counts the files of a body built elsewhere and `files` names those an agent gave
    or renamed, for its audit item."""
    autosave = connections.capabilities(account).uidplus
    folder = connections.special_folder(account, "drafts").path
    located = _append(
        connections, account, folder, composed.stored, DRAFT_FLAGS, composed.message_id
    )
    item = outgoing_item(account, draft, "ok", folder=folder, message_id=composed.message_id)
    if attachments is not None:
        item = replace(item, attachments=attachments, files=files or None)
    note(item)
    ref = None if located is None else located[0]
    replaced: Removal | None = None
    if replaces is not None and ref is not None and ref != replaces:
        replaced = try_remove_draft(connections, replaces, note)
    return SavedDraft(
        ref=ref,
        folder=folder,
        message_id=composed.message_id,
        parts=() if located is None else located[1].carried,
        inline=() if located is None else located[1].inline,
        replaced=replaced,
        autosave=autosave,
    )
