"""Calendar invitations (iCalendar, RFC 5545) that come by mail, read for a person or a model.

Nothing is kept as a calendar: an invitation is read from its message each time. All of it is the
sender's text, so reading one never raises: what cannot be read is left out, and a message whose
calendar part holds no event has no invitation.
"""

import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta, timezone
from typing import TYPE_CHECKING, Final, Literal
from urllib.parse import unquote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from mailroom_core.mail._mime import decode_bytes
from mailroom_core.mail.download import part_content
from mailroom_core.mail.errors import MailError
from mailroom_core.mail.identity import Addressed, from_identity
from mailroom_core.mail.recipients import Mailbox, deliverable_address
from mailroom_core.render import Address, clean_header, format_addresses, format_date

if TYPE_CHECKING:
    from collections.abc import Iterator

    from imapclient import IMAPClient

    from mailroom_core.config import AccountConfig
    from mailroom_core.mail.structure import MimePart, Structure

MAX_INVITE_BYTES: Final = 256 * 1024
"""Of a calendar part: a longer one (an event with files in it) is not read."""
_MAX_TEXT: Final = 300
_MAX_DEPTH: Final = 16
"""Components open inside each other: an event is the second, its alarm the third."""
_MAX_LISTED: Final = 20
"""Invited people `invite_text` names."""
_BREAK: Final = re.compile(r"\r\n|\r|\n")
_FOLD: Final = re.compile(r"(?:\r\n|\r|\n)[ \t]")
_ESCAPE: Final = re.compile(r"\\([\;,nN])")
_NAME: Final = re.compile(r"[A-Za-z0-9-]{1,64}")
_DATE: Final = re.compile(r"(\d{4})(\d{2})(\d{2})", re.ASCII)
_DATE_TIME: Final = re.compile(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)", re.ASCII)
_OFFSET: Final = re.compile(r"([+-])(\d{2})(\d{2})(\d{2})?", re.ASCII)
_DURATION: Final = re.compile(
    r"\+?P(?:(\d{1,4})W|(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?)",
    re.ASCII,
)
_UID: Final = re.compile(r"[^\x00-\x1f\x7f]{1,1000}")
"""A UID an answer can repeat on one line."""
_ZONE: Final = re.compile(r"[A-Za-z0-9_+/-]{1,64}")
_UTC_NAMES: Final = frozenset({"UTC", "ETC/UTC", "UCT", "ETC/UCT", "ZULU", "ETC/ZULU"})
_WEEKDAY: Final = re.compile(r"([+-]?[1-5])(MO|TU|WE|TH|FR|SA|SU)")
_WEEKDAYS: Final = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_CALENDAR_TYPES: Final = ("application/ics", "application/x-ics")

type Answer = Literal["accepted", "tentative", "declined"]
"""What an invited person answers."""
type InviteMethod = Literal["request", "cancel", "reply", "other"]
"""What the message does with its event (RFC 5546): asks for an answer, calls it off, answers it,
or anything else (an event only published, say)."""
type InviteMoment = datetime | date
"""A day for an event that lasts whole days; else an aware datetime, or a naive one for a time
wherever the reader is (a "floating" one)."""
type Frequency = Literal["daily", "weekly", "monthly", "yearly"]

_ANSWERS: Final[dict[str, Answer]] = {
    "ACCEPTED": "accepted",
    "TENTATIVE": "tentative",
    "DECLINED": "declined",
}
_METHODS: Final[dict[str, InviteMethod]] = {
    "REQUEST": "request",
    "CANCEL": "cancel",
    "REPLY": "reply",
}
_FREQUENCIES: Final[dict[str, Frequency]] = {
    "DAILY": "daily",
    "WEEKLY": "weekly",
    "MONTHLY": "monthly",
    "YEARLY": "yearly",
}


@dataclass(frozen=True, slots=True)
class InvitePerson:
    """An event's organizer, or one person invited to it."""

    address: str
    """As written, cleaned; not checked to be deliverable."""
    name: str | None = None
    answer: Answer | None = None
    """What they answered, as the sender has it."""


@dataclass(frozen=True, slots=True)
class Repeats:
    """How often an event repeats: every `every` days, weeks, months or years."""

    frequency: Frequency
    every: int = 1


@dataclass(frozen=True, slots=True, kw_only=True)
class Invite:
    """The event a message invites to, cancels or answers: the series' own when the part holds
    several of one series."""

    method: InviteMethod
    uid: str
    """As written, never shown: what ties an answer to its event."""
    sequence: int | None = None
    summary: str = ""
    location: str = ""
    start: InviteMoment | None = None
    """None when absent or in a time zone that cannot be told: a wrong time would be worse."""
    end: InviteMoment | None = None
    """When it ends; for whole days the day after the last, as iCalendar has it."""
    time_zone: str | None = None
    """The time zone `start` was written in: its IANA name, or its offset then (`+07:00`) where only
    the message describes it. None for whole days, and for a time in no zone or in UTC."""
    repeats: Repeats | None = None
    one_of_series: bool = False
    """It is about one date of a repeating event (`occurrence`), not all of it."""
    occurrence: InviteMoment | None = None
    """That date as the series had it; None when it cannot be read."""
    organizer: InvitePerson | None = None
    people: tuple[InvitePerson, ...] = ()
    cancelled: bool = False

    @property
    def all_day(self) -> bool:
        """It lasts whole days."""
        return self.start is not None and not isinstance(self.start, datetime)

    @property
    def last_day(self) -> date | None:
        """The last day of an event that lasts whole days."""
        if self.start is None or isinstance(self.start, datetime):
            return None
        if self.end is None or isinstance(self.end, datetime) or self.end <= self.start:
            return self.start
        return self.end - timedelta(days=1)


@dataclass(frozen=True, slots=True)
class _Property:
    name: str
    params: dict[str, str]
    value: str


@dataclass(slots=True)
class _Component:
    name: str
    properties: list[_Property] = field(default_factory=list)
    children: list[_Component] = field(default_factory=list)

    def first(self, name: str) -> _Property | None:
        return next((p for p in self.properties if p.name == name), None)

    def value(self, name: str) -> str:
        found = self.first(name)
        return "" if found is None else found.value

    def all(self, name: str) -> Iterator[_Property]:
        return (p for p in self.properties if p.name == name)


def _unquoted(text: str, separator: str) -> list[str]:
    """`text` split at each `separator` outside double quotes."""
    parts = []
    start = 0
    quoted = False
    for at, char in enumerate(text):
        if char == '"':
            quoted = not quoted
        elif char == separator and not quoted:
            parts.append(text[start:at])
            start = at + 1
    parts.append(text[start:])
    return parts


def _property(line: str) -> _Property | None:
    head = _unquoted(line, ":")[0]
    if len(head) == len(line):
        return None
    name, *params = _unquoted(head, ";")
    if not _NAME.fullmatch(name):
        return None
    pairs = (param.partition("=") for param in params)
    return _Property(
        name.upper(),
        {key.upper(): value.strip('"') for key, _, value in pairs},
        line[len(head) + 1 :],
    )


def _calendar(text: str) -> _Component:
    """The components of `text`, whatever is malformed left out: an END that closes nothing is
    skipped, and one that closes an outer component closes those inside it. It is read up to where
    components nest deeper than `_MAX_DEPTH`."""
    root = _Component("")
    open_: list[_Component] = [root]
    for line in _BREAK.split(_FOLD.sub("", text)):
        found = _property(line)
        if found is None:
            continue
        if found.name == "BEGIN":
            if len(open_) > _MAX_DEPTH:
                break
            child = _Component(found.value.strip().upper())
            open_[-1].children.append(child)
            open_.append(child)
        elif found.name == "END":
            name = found.value.strip().upper()
            at = next((i for i in range(len(open_) - 1, 0, -1) if open_[i].name == name), None)
            if at is not None:
                del open_[at:]
        else:
            open_[-1].properties.append(found)
    return root


def _text(value: str) -> str:
    """A TEXT value on one line, its escapes undone."""
    plain = _ESCAPE.sub(lambda m: " " if m.group(1) in "nN" else m.group(1), value)
    return clean_header(plain, _MAX_TEXT)


def _offset(value: str) -> timezone | None:
    found = _OFFSET.fullmatch(value.strip())
    if found is None:
        return None
    sign, hours, minutes, seconds = found.groups()
    delta = timedelta(hours=int(hours), minutes=int(minutes), seconds=int(seconds or 0))
    try:
        return timezone(-delta if sign == "-" else delta)
    except ValueError:
        return None


def _naive(value: str) -> datetime | None:
    """A DATE-TIME as written, whatever its zone."""
    found = _DATE_TIME.fullmatch(value.strip())
    if found is None:
        return None
    year, month, day, hour, minute, second = map(int, found.groups()[:6])
    try:
        return datetime.combine(date(year, month, day), time(hour, minute, min(second, 59)))
    except ValueError:
        return None


def _rule(value: str) -> dict[str, str]:
    pairs = (part.partition("=") for part in value.upper().split(";"))
    return {key.strip(): found.strip() for key, _, found in pairs}


def _yearly(start: datetime, rule: dict[str, str], year: int) -> datetime | None:
    """When a time zone's yearly rule starts in `year`: on the nth weekday of a month, as every
    zone in use has it, else on the day and month of `start`."""
    try:
        month = int(rule.get("BYMONTH", "") or start.month)
        found = _WEEKDAY.fullmatch(rule.get("BYDAY", ""))
        if found is None:
            return start.replace(year=year, month=month)
        nth, weekday = int(found.group(1)), _WEEKDAYS.index(found.group(2))
        if nth > 0:
            first = date(year, month, 1)
            day = first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (nth - 1))
        else:
            last = date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)
            day = last - timedelta(days=(last.weekday() - weekday) % 7 + 7 * (-nth - 1))
        return datetime.combine(day, start.time())
    except ValueError, OverflowError:
        return None


def _onset(observance: _Component, local: datetime) -> datetime | None:
    """The last time up to `local` that a time zone's STANDARD or DAYLIGHT period started."""
    start = _naive(observance.value("DTSTART"))
    if start is None or start > local:
        return None
    onsets = [start]
    rule = _rule(observance.value("RRULE"))
    if rule.get("FREQ") == "YEARLY":
        until = _naive(rule.get("UNTIL", ""))
        years = (_yearly(start, rule, year) for year in (local.year, local.year - 1))
        onsets += [at for at in years if at is not None and (until is None or at <= until)]
    onsets += [
        at
        for dates in observance.all("RDATE")
        for value in dates.value.split(",")
        if (at := _naive(value)) is not None
    ]
    return max(at for at in onsets if at <= local)


def _described(zone: _Component, local: datetime) -> timezone | None:
    """`local`'s offset in the zone a VTIMEZONE describes (Outlook's names are Windows' own)."""
    periods = [child for child in zone.children if child.name in ("STANDARD", "DAYLIGHT")]
    started = [(at, p) for p in periods if (at := _onset(p, local)) is not None]
    if started:
        _, current = max(started, key=lambda found: found[0])
        return _offset(current.value("TZOFFSETTO"))
    return _offset(periods[0].value("TZOFFSETFROM")) if periods else None


def _zoned(local: datetime, name: str, zones: dict[str, _Component]) -> datetime | None:
    if _ZONE.fullmatch(name):
        try:
            return local.replace(tzinfo=ZoneInfo(name))
        except ZoneInfoNotFoundError, ValueError, OSError:
            pass
    described = zones.get(name)
    offset = None if described is None else _described(described, local)
    return None if offset is None else local.replace(tzinfo=offset)


def _moment(found: _Property | None, zones: dict[str, _Component]) -> InviteMoment | None:
    """A DATE or DATE-TIME value; with a zone, in UTC."""
    if found is None:
        return None
    value = found.value.strip()
    day = _DATE.fullmatch(value)
    if day is not None:
        try:
            return date(*map(int, day.groups()))
        except ValueError:
            return None
    local = _naive(value)
    if local is None:
        return None
    if value.endswith("Z"):
        return local.replace(tzinfo=UTC)
    name = found.params.get("TZID")
    if name is None:
        return local
    zoned = _zoned(local, name, zones)
    try:
        return None if zoned is None else zoned.astimezone(UTC)
    except OverflowError:
        return None


def _time_zone(found: _Property | None, zones: dict[str, _Component]) -> str | None:
    """The time zone a DATE-TIME was written in, as `Invite.time_zone` has it."""
    name = None if found is None else found.params.get("TZID")
    if found is None or name is None or found.value.strip().endswith("Z"):
        return None
    if name.upper() in _UTC_NAMES:
        return None
    local = _naive(found.value)
    zoned = None if local is None else _zoned(local, name, zones)
    if zoned is None:
        return None
    return zoned.tzinfo.key if isinstance(zoned.tzinfo, ZoneInfo) else f"{zoned:%:z}"


def _end(
    event: _Component, start: InviteMoment | None, zones: dict[str, _Component]
) -> InviteMoment | None:
    end = _moment(event.first("DTEND"), zones)
    if end is not None or start is None:
        return end
    found = _DURATION.fullmatch(event.value("DURATION").strip())
    if found is None:
        return None
    weeks, days, hours, minutes, seconds = (int(group or 0) for group in found.groups())
    try:
        return start + timedelta(
            weeks=weeks, days=days, hours=hours, minutes=minutes, seconds=seconds
        )
    except OverflowError:
        return None


def _person(found: _Property) -> InvitePerson | None:
    scheme, _, rest = found.value.strip().partition(":")
    if scheme.lower() != "mailto":
        return None
    address = clean_header(unquote(rest.partition("?")[0]), 254)
    if "@" not in address:
        return None
    name = clean_header(found.params.get("CN", ""), 100)
    return InvitePerson(
        address,
        name if name.lower() not in ("", address.lower()) else None,
        _ANSWERS.get(found.params.get("PARTSTAT", "").upper()),
    )


def _repeats(value: str) -> Repeats | None:
    rule = _rule(value)
    frequency = _FREQUENCIES.get(rule.get("FREQ", ""))
    if frequency is None:
        return None
    every = rule.get("INTERVAL", "1")
    return Repeats(frequency, int(every) if re.fullmatch(r"[1-9][0-9]{0,2}", every) else 1)


def parse_invite(text: str) -> Invite | None:
    """The invitation a calendar part holds; None when it holds no event."""
    root = _calendar(text)
    calendar = next((c for c in root.children if c.name == "VCALENDAR"), None)
    if calendar is None:
        return None
    events = [child for child in calendar.children if child.name == "VEVENT"]
    if not events:
        return None
    # The series itself before the dates of it that differ.
    event = next((e for e in events if e.first("RECURRENCE-ID") is None), events[0])
    zones = {c.value("TZID").strip(): c for c in calendar.children if c.name == "VTIMEZONE"}
    start = _moment(event.first("DTSTART"), zones)
    sequence = event.value("SEQUENCE").strip()
    organizer = event.first("ORGANIZER")
    method = _METHODS.get(calendar.value("METHOD").strip().upper(), "other")
    changed = event.first("RECURRENCE-ID")
    return Invite(
        method=method,
        uid=event.value("UID").strip(),
        sequence=int(sequence) if re.fullmatch(r"[0-9]{1,9}", sequence) else None,
        summary=_text(event.value("SUMMARY")),
        location=_text(event.value("LOCATION")),
        start=start,
        end=_end(event, start, zones),
        time_zone=None if start is None else _time_zone(event.first("DTSTART"), zones),
        repeats=_repeats(event.value("RRULE")),
        one_of_series=changed is not None,
        occurrence=_moment(changed, zones),
        organizer=None if organizer is None else _person(organizer),
        people=tuple(p for a in event.all("ATTENDEE") if (p := _person(a)) is not None),
        cancelled=method == "cancel" or event.value("STATUS").strip().upper() == "CANCELLED",
    )


def invite_part(structure: Structure) -> MimePart | None:
    """The part an invitation is read from: the calendar part, else an attached .ics file."""
    if structure.calendar is not None:
        return structure.parts[structure.calendar.part]
    return next(
        (
            structure.parts[info.part]
            for info in structure.attachments
            if info.type in _CALENDAR_TYPES or (info.name or "").lower().endswith(".ics")
        ),
        None,
    )


def fetch_invite(client: IMAPClient, uid: int, structure: Structure) -> Invite | None:
    """The invitation of a message, read with `BODY.PEEK`; None when it has none, or one longer
    than `MAX_INVITE_BYTES`."""
    part = invite_part(structure)
    if part is None or part.decoded_size > 2 * MAX_INVITE_BYTES:
        return None
    data = part_content(client, uid, part, MAX_INVITE_BYTES + 1)
    if len(data) > MAX_INVITE_BYTES:
        return None
    return parse_invite(decode_bytes(data, part.charset or "utf-8"))


def organizer_address(invite: Invite) -> str | None:
    """Where an answer to `invite` goes; None when it takes none: it asks for none, is cancelled,
    or lacks what an answer must name (an answer about one date of a series that cannot be read
    would be taken for the whole series)."""
    if (
        invite.method != "request"
        or invite.cancelled
        or invite.organizer is None
        or not _UID.fullmatch(invite.uid)
        or (invite.one_of_series and invite.occurrence is None)
    ):
        return None
    try:
        return deliverable_address(invite.organizer.address)
    except MailError:
        return None


def answering_identity(
    account: AccountConfig, invite: Invite, addressed: Addressed
) -> Mailbox | None:
    """The account's identity that answers `invite`: the one invited, else the one its message
    was sent to, else the default. None when it takes no answer, or the account organizes it."""
    organizer = organizer_address(invite)
    identities = {identity.address.lower() for identity in account.identities}
    if organizer is None or organizer in identities:
        return None
    invited = next(
        (p.address for p in invite.people if p.address.lower() in identities),
        None,
    )
    return from_identity(account, invited, addressed)


def moment_in(moment: datetime, time_zone: str) -> datetime:
    """`moment` in UTC, a floating time (`InviteMoment`) taken in `time_zone`."""
    local = moment if moment.tzinfo is not None else moment.replace(tzinfo=ZoneInfo(time_zone))
    try:
        return local.astimezone(UTC)
    except OverflowError:
        return local.replace(tzinfo=UTC)


def _when(invite: Invite, time_zone: str) -> str:
    start = invite.start
    if start is None:
        return "(no time that could be read)"
    if not isinstance(start, datetime):
        last = invite.last_day
        days = start.isoformat() if last in (None, start) else f"{start} to {last}"
        return f"{days} (all day)"
    shown = format_date(moment_in(start, time_zone), time_zone)
    if not isinstance(invite.end, datetime):
        return shown
    end = format_date(moment_in(invite.end, time_zone), time_zone)
    return f"{shown} to {end.removeprefix(f'{shown[:10]} ')}"


def _repeats_text(repeats: Repeats) -> str:
    if repeats.every == 1:
        return repeats.frequency
    unit = {"daily": "days", "weekly": "weeks", "monthly": "months", "yearly": "years"}
    return f"every {repeats.every} {unit[repeats.frequency]}"


def _person_text(person: InvitePerson) -> str:
    shown = format_addresses([Address(person.name, person.address)])
    return shown if person.answer is None else f"{shown} ({person.answer})"


def invite_text(invite: Invite, time_zone: str) -> str:
    """The invitation as a model reads it, for inside the untrusted-content envelope."""
    heading = {
        "request": "Invitation",
        "cancel": "Cancelled event",
        "reply": "Answer to an invitation",
        "other": "Event",
    }[invite.method]
    if invite.cancelled and invite.method != "cancel":
        heading += " (cancelled)"
    lines = [f"{heading}: {invite.summary or '(no title)'}", f"When: {_when(invite, time_zone)}"]
    if invite.repeats is not None:
        lines.append(f"Repeats: {_repeats_text(invite.repeats)}")
    if invite.one_of_series:
        lines.append("Only this date of a repeating event.")
    if invite.location:
        lines.append(f"Where: {invite.location}")
    if invite.organizer is not None:
        lines.append(f"Organizer: {_person_text(invite.organizer)}")
    if invite.people:
        listed = ", ".join(map(_person_text, invite.people[:_MAX_LISTED]))
        more = len(invite.people) - _MAX_LISTED
        lines.append(f"Invited: {listed}{f' and {more} more' if more > 0 else ''}")
    return "\n".join(lines)
