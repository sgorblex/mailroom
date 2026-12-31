"""Writing drafts: create, update and delete, over ``mailroom.mail.service`` (never over
mailroom-core directly). Behaviour and inputs are mailroom-mcp's ``draft_create``, ``draft_update``
and ``draft_delete``, with this server's account naming and the app's refs; ``draft_import`` saves
a message built elsewhere as it is, and answers its checks. Nothing here sends.

A draft is saved in the account's Drafts folder as a new message: an update saves the next version
and removes the old one (``docs/requirements/mail-client.md``, *The own-draft exception*), so the
draft gets a new ref. The account's send mode ``off`` refuses all three.

The result gives the draft's ref, from which identity and to whom, read back from the stored draft
(every address inside the untrusted-content envelope: a reply takes them from an email).
"""

from __future__ import annotations

import uuid
from typing import TYPE_CHECKING, Annotated, Any, Final

from pydantic import Field, StrictBool

from mailroom.errors import Refusal, mail_refusal
from mailroom.mail import service, signatures
from mailroom.mail.service import DraftFields, ImportFields, KeptPart
from mailroom.mcp.tool import Arguments, Hints, Tool, ZonedArguments, text_result
from mailroom.mcp.tools.files import Files, check_count, uploads_of
from mailroom.mcp.tools.mail_read import RefText, named_account
from mailroom.mcp.tools.outgoing import (
    ASK_READ_RECEIPT,
    INCLUDE_SIGNATURE,
    SENDER,
    AccountId,
    Addresses,
    AttachmentRef,
    Attachments,
    Html,
    Sender,
    SignatureName,
    Subject,
    Text,
    check_body,
    keep_of,
    recipients,
    signature_choice,
    who,
)
from mailroom_core.mail import MAX_HTML_BYTES, MAX_UPLOADS, format_ref
from mailroom_core.render import (
    PieceNotOnceError,
    untrusted,
    with_html_replaced,
    with_text_replaced,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

    from mcp import types

    from mailroom.mcp.tool import ToolCall
    from mailroom_core.mail import Draft, Finding, InlinePart, SavedDraft

DRAFT: Final = Hints(open_world=True)
"""Adds a message to Drafts and nothing else."""
DRAFT_REPLACING: Final = Hints(destructive=True, open_world=True)
"""An edited draft is a new message and the old version is removed (or moved to Trash)."""
MAX_EDITS: Final = 50
_NOT_EDITABLE: Final = (
    f"{service.DRAFT_NOT_EDITABLE} Look for it in the account's Sent folder, or tell the user."
)


class DraftCreateArguments(ZonedArguments):
    account_id: AccountId | None = None
    subject: Subject | None = Field(
        default=None, description='Subject; for a reply, "Re: " plus the original\'s by default.'
    )
    sender: Sender | None = SENDER
    to: Addresses | None = None
    cc: Addresses | None = None
    bcc: Addresses | None = None
    text: Text | None = None
    html: Html | None = None
    attachments: Attachments | None = None
    files: Files | None = None
    reply_to: RefText | None = Field(
        default=None, description="Ref of the message this draft answers."
    )
    reply_all: StrictBool = Field(
        default=False, description="With reply_to: also address its other recipients."
    )
    quote: StrictBool = Field(
        default=True, description="With reply_to: quote the original under the text."
    )
    include_signature: StrictBool = INCLUDE_SIGNATURE
    signature: SignatureName | None = None
    ask_read_receipt: StrictBool = ASK_READ_RECEIPT


class DraftEdit(Arguments):
    old: Annotated[str, Field(min_length=1, max_length=MAX_HTML_BYTES)] = Field(
        description=(
            "The piece to replace, copied exactly as the draft was read, long enough to be in one "
            "place only."
        )
    )
    new: Annotated[str, Field(max_length=MAX_HTML_BYTES)] = Field(
        description='What goes there instead; "" takes the piece out.'
    )


class DraftUpdateArguments(Arguments):
    ref: RefText = Field(description="Ref of the draft, from draft_create or a listing of Drafts.")
    subject: Subject | None = None
    sender: Sender | None = SENDER
    to: Addresses | None = None
    cc: Addresses | None = None
    bcc: Addresses | None = None
    text: Text | None = None
    html: Html | None = None
    edits: Annotated[list[DraftEdit], Field(min_length=1, max_length=MAX_EDITS)] | None = Field(
        default=None,
        description=(
            "Changes to parts of the body, in place of text or html: each replaces one piece and "
            "leaves the rest, in order, each on what the ones before it made. In a formatted "
            "draft both pieces are HTML, in another plain text (also in one another app formatted "
            "in ways an update cannot keep: its formatting goes, and the read says so). If a piece "
            "is not there, or is in more than one place, nothing is changed."
        ),
    )
    attachments: Attachments | None = None
    files: Files | None = None
    ask_read_receipt: StrictBool | None = Field(
        default=None,
        description=(
            "Whether it asks whoever gets it for a read receipt, only as the user wants; left "
            "out, as it did."
        ),
    )


class ImportedPart(AttachmentRef):
    content_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=250,
        description=(
            "Makes it an inline image: the Content-ID its HTML shows it by, as cid:<content_id>. "
            "Without one it is attached, unless the HTML names it by its file name."
        ),
    )


class DraftImportArguments(Arguments):
    account_id: AccountId | None = None
    eml: Annotated[str, Field(min_length=1, max_length=MAX_HTML_BYTES)] | None = Field(
        default=None,
        description=(
            "The whole message as an .eml (RFC 5322) file's text, with its MIME parts: kept as "
            "it was built. Its To, Cc and Subject are used unless given here; never its From."
        ),
    )
    html: Html | None = None
    attachments: Annotated[list[ImportedPart], Field(max_length=MAX_UPLOADS)] | None = Field(
        default=None,
        description=(
            "With html: parts of existing messages, by ref and part, to carry: images it shows "
            "(by content_id, or by file name in a relative path or cid:) and attachments."
        ),
    )
    sender: Sender | None = SENDER
    to: Addresses | None = None
    cc: Addresses | None = None
    bcc: Addresses | None = None
    subject: Subject | None = None


class DraftDeleteArguments(Arguments):
    ref: RefText = Field(description="Ref of the draft.")


def _compose_id() -> str:
    """What every version of a draft builds its Message-ID on."""
    return uuid.uuid4().hex


def _answered_ref(draft: Draft) -> str | None:
    return None if draft.answers is None else format_ref(draft.answers)


def _forwarded_ref(draft: Draft) -> str | None:
    return None if draft.forwards is None else format_ref(draft.forwards)


async def _saved(call: ToolCall, saved: SavedDraft) -> str:
    """The sentence for a save, from the draft as it is stored: its identity and recipients are
    read back, since a reply takes them from an email."""
    if saved.ref is None:
        return (
            "Draft saved in Drafts (its ref could not be read back; list Drafts to find it). "
            "Not sent."
        )
    ref = format_ref(saved.ref)
    attachments = f"{len(saved.parts)} attachment(s). Not sent."
    try:
        stored = await call.thread(
            lambda: service.read_draft(call.ctx, call.user_id, ref, via="mcp")
        )
    except Refusal:  # it is saved: an error here would invite a second copy
        return (
            f"Draft saved as {ref}: {attachments} "
            "Its recipients could not be read back; read it before sending."
        )
    draft = stored.draft
    recipients_text = who(draft.sender, draft.to, draft.cc, draft.bcc)
    return f"Draft saved as {ref}: {recipients_text}, {attachments}"


async def _signature(
    call: ToolCall, choice: signatures.Choice, account: int, sender: str | None
) -> signatures.Signature | None:
    if choice is False:
        return None
    return await call.thread(
        lambda: service.identity_signature(call.ctx, call.user_id, account, sender, choice)
    )


async def _draft_create(args: DraftCreateArguments, call: ToolCall) -> types.CallToolResult:
    check_body(args.text, args.html)
    choice = signature_choice(args.signature, include=args.include_signature)
    text = args.text or ""
    to, cc, bcc = recipients(args.to), recipients(args.cc), recipients(args.bcc)
    keep = keep_of(args.attachments)
    uploads = await uploads_of(call, args.files)
    check_count(uploads, len(keep))
    if args.reply_to is None:
        account = await named_account(args.account_id, call)
        signed = await _signature(call, choice, account, args.sender)
        fields = DraftFields(
            account=account,
            compose_id=_compose_id(),
            sender=args.sender,
            to=to or (),
            cc=cc or (),
            bcc=bcc or (),
            subject=args.subject or "",
            text=signatures.signed_text(text, signed),
            html=signatures.signed_html(args.html, signed),
            keep=keep,
            asks_receipt=args.ask_read_receipt,
        )
    else:
        answered = args.reply_to
        prefilled = await call.thread(
            lambda: service.prefill(
                call.ctx,
                call.user_id,
                answered,
                "reply_all" if args.reply_all else "reply",
                signature=False,
                via="mcp",
            )
        )
        if args.account_id is not None and args.account_id != prefilled.account:
            raise Refusal("invalid", "invalid_argument", "reply_to belongs to another account.")
        sender = args.sender or prefilled.sender
        signed = await _signature(call, choice, prefilled.account, sender)
        body = signatures.signed_text(text, signed)
        html = signatures.signed_html(args.html, signed)
        fields = DraftFields(
            account=prefilled.account,
            compose_id=_compose_id(),
            answers=answered,
            sender=sender,
            to=prefilled.to if to is None else to,
            cc=prefilled.cc if cc is None else cc,
            bcc=bcc or (),
            subject=prefilled.subject if args.subject is None else args.subject,
            text=f"{body}{prefilled.text}" if args.quote else body,
            html=f"{html}{prefilled.html or ''}" if html is not None and args.quote else html,
            keep=keep,
            asks_receipt=args.ask_read_receipt,
        )
    saved = await call.thread(
        lambda: service.save_draft(call.ctx, call.user_id, fields, uploads, origin=call.origin)
    )
    return text_result(await _saved(call, saved))


def _edited(body: str, edits: Sequence[DraftEdit], *, html: bool) -> str:
    """``body`` with each edit made; refused, naming the edit and quoting nothing, unless its piece
    is in exactly one place."""
    replaced = with_html_replaced if html else with_text_replaced
    form = "HTML" if html else "plain text"
    for number, edit in enumerate(edits, 1):
        try:
            body = replaced(body, edit.old, edit.new)
        except PieceNotOnceError as error:
            if error.several:
                why = f"is in more than one place in the draft's {form}. Give more around it."
            elif html:
                why = (
                    "is not in the draft's HTML. Read it as HTML again and copy the piece exactly, "
                    "with its tags and its &amp; and &nbsp; as they are."
                )
            else:
                why = (
                    "is not in the draft's plain text. Read the draft again, with quoted text "
                    "included if it is in the quote or the signature, and copy the piece exactly."
                )
            raise mail_refusal(
                "invalid_argument",
                f"Nothing was changed: the old piece of edit {number} {why}",
            ) from None
    return body


async def _draft_update(args: DraftUpdateArguments, call: ToolCall) -> types.CallToolResult:
    check_body(args.text, args.html, required=False)
    if args.edits is not None and (args.text is not None or args.html is not None):
        raise mail_refusal("invalid_argument", "Give edits, or the whole body, not both.")
    to, cc, bcc = recipients(args.to), recipients(args.cc), recipients(args.bcc)
    uploads = await uploads_of(call, args.files)
    try:
        current = await call.thread(
            lambda: service.read_draft(call.ctx, call.user_id, args.ref, via="mcp")
        )
    except Refusal as refusal:
        # Its delivery is what normally takes a draft written elsewhere away.
        if refusal.code in service.DRAFT_GONE and await call.thread(
            lambda: service.send_holds(call.ctx, call.user_id, args.ref)
        ):
            raise Refusal("conflict", "draft_not_editable", _NOT_EDITABLE) from None
        raise
    if current.send is not None and current.send.state in service.SEND_HOLDS_THE_DRAFT:
        raise Refusal("conflict", "draft_not_editable", _NOT_EDITABLE)
    draft = current.draft
    if args.attachments is None:
        ref = format_ref(draft.ref)
        keep = [KeptPart(ref, part.part) for part in draft.attachments]
    else:
        keep = keep_of(args.attachments)
    check_count(uploads, len(keep))
    # New text replaces the HTML; else the HTML stays, or is replaced, with the draft's images it
    # still shows.
    html = draft.html if args.html is None and args.text is None else args.html
    text = draft.text if args.text is None else args.text
    if args.edits is not None:
        if draft.designed:
            raise mail_refusal("invalid_argument", service.DESIGNED_KEPT)
        edits, formatted = args.edits, draft.html
        if formatted is None:
            text = await call.thread(lambda: _edited(draft.text, edits, html=False))
        else:
            html = await call.thread(lambda: _edited(formatted, edits, html=True))
    shown = draft.inline if html else ()
    keep_inline = [KeptPart(format_ref(draft.ref), part.info.part) for part in shown]
    fields = DraftFields(
        account=draft.ref.account,
        compose_id=draft.compose_id or _compose_id(),
        ref=args.ref,
        answers=_answered_ref(draft),
        forwards=_forwarded_ref(draft),
        sender=args.sender or (draft.sender[0].address if draft.sender else None),
        to=draft.to if to is None else to,
        cc=draft.cc if cc is None else cc,
        bcc=draft.bcc if bcc is None else bcc,
        subject=draft.subject if args.subject is None else args.subject,
        text=text,
        html=html,
        keep=keep,
        keep_inline=keep_inline,
        asks_receipt=args.ask_read_receipt,
    )
    saved = await call.thread(
        lambda: service.save_draft(call.ctx, call.user_id, fields, uploads, origin=call.origin)
    )
    gone = {"expunged": "removed", "trashed": "moved to Trash"}.get(saved.replaced or "")
    if saved.ref is None:
        previous = " The previous version was left in place."
    elif gone is None:
        previous = " The previous version could not be removed from Drafts."
    else:
        previous = f" The previous version was {gone}."
    if not draft.lossy:
        lossy = ""
    elif draft.html is None:
        lossy = (
            " The previous version had HTML or more text than is read; this one keeps its plain "
            "text only."
        )
    else:
        lossy = (
            " The previous version had an invite with no name, formatting or images a save does "
            "not keep, or more than is read; this one leaves those out."
        )
    # New text drops the images with the rest of the formatting, as its description says.
    gone_images = "" if args.text is not None else _images_gone(draft.inline, saved)
    return text_result(f"{await _saved(call, saved)}{previous}{lossy}{gone_images}")


def _images_gone(shown: Sequence[InlinePart], saved: SavedDraft) -> str:
    """The sentence for the images of the previous version that new HTML no longer shows: an agent
    that changed a ``cid:`` source would not notice."""
    if saved.ref is None:
        return ""
    kept = {part.content_id for part in saved.inline}
    gone = sum(part.content_id not in kept for part in shown)
    if gone == 0:
        return ""
    return (
        f" {gone} image(s) of the previous version are gone: the new HTML does not name them by "
        "their cid: source."
    )


def _findings_text(findings: tuple[Finding, ...]) -> str:
    if not findings:
        return " Checks before sending: nothing to look at."
    lines = [
        f"- {finding.text}" + (f" {untrusted(', '.join(finding.items))}" if finding.items else "")
        for finding in findings
    ]
    return "\nChecks before sending (tell the user):\n" + "\n".join(lines)


async def _draft_import(args: DraftImportArguments, call: ToolCall) -> types.CallToolResult:
    if (args.eml is None) == (args.html is None) or (args.eml is not None and args.attachments):
        raise Refusal(
            "invalid", "invalid_argument", "Give eml, or html with its attachments: one of them."
        )
    account = await named_account(args.account_id, call)
    fields = ImportFields(
        account=account,
        compose_id=_compose_id(),
        sender=args.sender,
        to=recipients(args.to),
        cc=recipients(args.cc),
        bcc=recipients(args.bcc),
        subject=args.subject,
        eml=None if args.eml is None else args.eml.encode("utf-8", "replace"),
        html=args.html,
        keep=[
            KeptPart(part.ref, part.part, part.name, part.content_id)
            for part in args.attachments or ()
        ],
    )
    imported = await call.thread(
        lambda: service.import_draft(call.ctx, call.user_id, fields, origin=call.origin)
    )
    saved = await _saved(call, imported.saved)
    return text_result(f"{saved}{_findings_text(imported.findings)}")


async def _draft_delete(args: DraftDeleteArguments, call: ToolCall) -> types.CallToolResult:
    removed = await call.thread(
        lambda: service.delete_draft(call.ctx, call.user_id, args.ref, origin=call.origin)
    )
    return text_result("Draft deleted." if removed == "expunged" else "Draft moved to Trash.")


MAIL_DRAFT_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="draft_create",
        title="Create a draft",
        description=(
            "Save a new message in Drafts without sending it. With `reply_to`, it answers that "
            "message: threaded, addressed to its sender (all its recipients with reply_all), "
            "from the identity it was sent to, and quoting it. `files` attaches new files, "
            "`attachments` those of existing messages. The result gives the draft's ref."
        ),
        group="mail_draft",
        arguments=DraftCreateArguments,
        hints=DRAFT,
        run=_draft_create,
    ),
    Tool(
        name="draft_update",
        title="Change a draft",
        description=(
            "Change a draft in Drafts: any field given replaces the old one, the rest is kept "
            "(attachments too, unless `attachments` is given; `files` adds new ones to them). "
            "The draft gets a new ref; the old one stops working. New `text` or `html` replaces "
            "the whole body: `text` drops its formatting and images, and the signature and quoted "
            "message are lost unless given back. To change part of the body, use `edits` instead; "
            "of a formatted draft, read it as HTML first. A draft "
            "written elsewhere may lose some formatting or images; the answer says so. "
            "Refused once the draft was sent or may have been."
        ),
        group="mail_draft",
        arguments=DraftUpdateArguments,
        hints=DRAFT_REPLACING,
        run=_draft_update,
    ),
    Tool(
        name="draft_import",
        title="Import a designed message as a draft",
        description=(
            "Save a message built elsewhere (a designed HTML email) in Drafts as it was built, "
            "without sending it: an .eml as `eml`, or `html` with its images and attachments. "
            "Scripts, forms, event handlers, style sheets and anything remote but links are "
            "removed. The answer gives the draft's ref and the checks to show the user before "
            "it is sent: what was removed, images without alt text, cid: references with no "
            "part and parts never shown, HTML past Gmail's 102 KB clip, a missing text part, a "
            "message over the attachment limit. draft_update cannot change it: import it again."
        ),
        group="mail_draft",
        arguments=DraftImportArguments,
        hints=DRAFT,
        run=_draft_import,
    ),
    Tool(
        name="draft_delete",
        title="Delete a draft",
        description=(
            "Delete a draft from Drafts. A draft Mailroom wrote is removed; one written "
            "elsewhere is moved to Trash."
        ),
        group="mail_draft",
        arguments=DraftDeleteArguments,
        hints=DRAFT_REPLACING,
        run=_draft_delete,
    ),
)
