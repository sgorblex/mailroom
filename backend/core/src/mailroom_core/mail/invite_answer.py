"""The answer to a calendar invitation: a message to its organizer with an iCalendar REPLY
(iTIP, RFC 5546, sent as RFC 6047 says), which their calendar reads. The host sends it through the
gate as any other message."""

import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final

from mailroom_core.mail.compose import MessageInput, OutgoingCalendar
from mailroom_core.mail.errors import MailError
from mailroom_core.mail.invites import Answer, answering_identity, fetch_invite, organizer_address
from mailroom_core.mail.read import fetch_structure
from mailroom_core.mail.recipients import Mailbox
from mailroom_core.mail.ref import check_fresh
from mailroom_core.mail.reply import threading
from mailroom_core.render import clean_header

if TYPE_CHECKING:
    from mailroom_core.config import AccountConfig
    from mailroom_core.mail.imap import MailboxContext, MailConnections
    from mailroom_core.mail.invites import Invite, InviteMoment
    from mailroom_core.mail.ref import MessageRef
    from mailroom_core.mail.reply import Original

MAX_COMMENT_CHARS: Final = 2000
_MAX_LINE: Final = 75
"""Bytes of a content line before it is folded (RFC 5545, 3.1)."""
_SPECIAL: Final = re.compile(r"[\\;,]")
_PARTSTAT: Final[dict[Answer, str]] = {
    "accepted": "ACCEPTED",
    "tentative": "TENTATIVE",
    "declined": "DECLINED",
}
_SUBJECT: Final[dict[Answer, str]] = {
    "accepted": "Accepted",
    "tentative": "Tentative",
    "declined": "Declined",
}
_SENTENCE: Final[dict[Answer, str]] = {
    "accepted": "{} accepted this invitation.",
    "tentative": "{} tentatively accepted this invitation.",
    "declined": "{} declined this invitation.",
}


def read_invite(connections: MailConnections, ref: MessageRef) -> Invite:
    """The invitation of a message, read under EXAMINE; `invalid_argument` when it has none."""

    def run(context: MailboxContext) -> Invite | None:
        check_fresh(ref, context.uid_validity)
        _data, structure = fetch_structure(context, ref.uid, [])
        return fetch_invite(context.client, ref.uid, structure)

    invite = connections.with_mailbox(ref.account, ref.folder, True, run)
    if invite is None:
        raise MailError("invalid_argument", "This message holds no calendar invitation.")
    return invite


def _folded(line: str) -> str:
    """`line` in lines of at most `_MAX_LINE` bytes, never splitting a character."""
    lines = [""]
    room = _MAX_LINE
    for char in line:
        size = len(char.encode())
        if size > room:
            lines.append("")
            room = _MAX_LINE - 1
        lines[-1] += char
        room -= size
    return "\r\n ".join(lines)


def _text(value: str) -> str:
    lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\\n".join(_SPECIAL.sub(r"\\\g<0>", clean_header(line)) for line in lines)


def _moment(name: str, moment: InviteMoment) -> str:
    if not isinstance(moment, datetime):
        return f"{name};VALUE=DATE:{moment:%Y%m%d}"
    return f"{name}:{moment:%Y%m%dT%H%M%S}{'' if moment.tzinfo is None else 'Z'}"


def _person(name: str, address: str, shown: str | None, *params: str) -> str:
    # A quoted parameter value has no way to hold a quote.
    common = [] if shown is None else [f'CN="{clean_header(shown, 100).replace(chr(34), "")}"']
    return f"{';'.join((name, *params, *common))}:mailto:{address}"


def _reply(
    invite: Invite, organizer: str, me: Mailbox, answer: Answer, comment: str, at: datetime
) -> str:
    """The REPLY: the event by its UID, sequence and date, and the one person answering."""
    # As the invitation wrote it: the organizer's calendar looks for that address.
    invited = next((p.address for p in invite.people if p.address.lower() == me.address), None)
    shown = None if invite.organizer is None else invite.organizer.name
    lines = [
        "BEGIN:VCALENDAR",
        "PRODID:-//Mailroom//Mailroom//EN",
        "VERSION:2.0",
        "METHOD:REPLY",
        "BEGIN:VEVENT",
        f"UID:{invite.uid}",
        _moment("DTSTAMP", at.astimezone(UTC)),
        *([] if invite.sequence is None else [f"SEQUENCE:{invite.sequence}"]),
        *([] if invite.occurrence is None else [_moment("RECURRENCE-ID", invite.occurrence)]),
        *([] if invite.start is None else [_moment("DTSTART", invite.start)]),
        *([] if invite.end is None else [_moment("DTEND", invite.end)]),
        _person("ORGANIZER", organizer, shown),
        _person("ATTENDEE", invited or me.address, me.name, f"PARTSTAT={_PARTSTAT[answer]}"),
        *([f"SUMMARY:{_text(invite.summary)}"] if invite.summary else []),
        *([f"COMMENT:{_text(comment)}"] if comment else []),
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return "".join(f"{_folded(line)}\r\n" for line in lines)


def invite_answer(
    account: AccountConfig,
    original: Original,
    invite: Invite,
    answer: Answer,
    *,
    comment: str = "",
    at: datetime | None = None,
) -> MessageInput:
    """The message that answers `invite`, which came in `original`, from the identity invited
    (`answering_identity`) to the organizer alone, with a `comment` for them. `invalid_argument`
    when it takes no answer."""
    me = answering_identity(account, invite, original.addressed)
    organizer = organizer_address(invite)
    if me is None or organizer is None:
        raise MailError("invalid_argument", "This invitation takes no answer.")
    if len(comment) > MAX_COMMENT_CHARS:
        raise MailError("invalid_argument", f"A comment is at most {MAX_COMMENT_CHARS} characters.")
    said = comment.strip()
    title = invite.summary or original.subject
    sentence = _SENTENCE[answer].format(me.name or me.address)
    thread = threading(original)
    return MessageInput(
        sender=me,
        to=(Mailbox(organizer, None if invite.organizer is None else invite.organizer.name),),
        subject=f"{_SUBJECT[answer]}: {title}" if title else _SUBJECT[answer],
        text="\n\n".join(part for part in (sentence, title, said) if part) + "\n",
        in_reply_to=thread.in_reply_to,
        references=thread.references,
        calendar=OutgoingCalendar(
            "REPLY", _reply(invite, organizer, me, answer, said, at or datetime.now(UTC))
        ),
    )
