"""Calendar invitations read from mail (``mail.invites``), the senders' own forms and nonsense, and
their answers (``mail.invite_answer``)."""

from datetime import UTC, date, datetime
from email import message_from_bytes, policy
from typing import Any

import pytest

from mailroom_core.config import AccountConfig
from mailroom_core.mail import (
    Addressed,
    Answer,
    Invite,
    InvitePerson,
    Mailbox,
    MailError,
    MessageInput,
    MessageRef,
    Original,
    Repeats,
    compose,
    invite_answer,
    parse_invite,
)
from mailroom_core.mail.invites import answering_identity, invite_text

OUTLOOK_ZONE = """BEGIN:VTIMEZONE
TZID:W. Europe Standard Time
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3
END:DAYLIGHT
END:VTIMEZONE
"""


def calendar(event: str, *, method: str = "REQUEST", zones: str = "") -> str:
    text = (
        f"BEGIN:VCALENDAR\nVERSION:2.0\nMETHOD:{method}\n{zones}"
        f"BEGIN:VEVENT\nUID:e1@example.org\n{event}\nEND:VEVENT\nEND:VCALENDAR\n"
    )
    return text.replace("\n", "\r\n")


def read(event: str, *, method: str = "REQUEST", zones: str = "") -> Invite:
    found = parse_invite(calendar(event, method=method, zones=zones))
    assert found is not None
    return found


def test_reads_an_invitation() -> None:
    found = read(
        "SEQUENCE:2\n"
        "SUMMARY:Planning\\, part 1\\; with a very lo\n ng title\n"
        "LOCATION:Room 2\\nSecond floor\n"
        "DTSTART;TZID=Europe/Rome:20261214T100000\n"
        "DTEND;TZID=Europe/Rome:20261214T113000\n"
        "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO\n"
        'ORGANIZER;CN="Rossi, Ana":mailto:ana@example.org\n'
        "ATTENDEE;PARTSTAT=ACCEPTED;CN=ana@example.org:MAILTO:ana@example.org\n"
        "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:bo@example.org\n"
        "ATTENDEE:urn:uuid:1234"
    )
    assert found == Invite(
        method="request",
        uid="e1@example.org",
        sequence=2,
        summary="Planning, part 1; with a very long title",
        location="Room 2 Second floor",
        start=datetime(2026, 12, 14, 9, tzinfo=UTC),
        end=datetime(2026, 12, 14, 10, 30, tzinfo=UTC),
        time_zone="Europe/Rome",
        repeats=Repeats("weekly", 2),
        organizer=InvitePerson("ana@example.org", "Rossi, Ana"),
        people=(
            InvitePerson("ana@example.org", None, "accepted"),
            InvitePerson("bo@example.org"),
        ),
    )


@pytest.mark.parametrize(
    ("local", "utc"),
    [
        ("20260701T100000", 8),
        ("20261214T100000", 9),
        ("20260329T010000", 0),
        ("20260329T040000", 2),
    ],
)
def test_reads_a_time_zone_only_the_message_describes(local: str, utc: int) -> None:
    found = read(f"DTSTART;TZID=W. Europe Standard Time:{local}", zones=OUTLOOK_ZONE)
    assert isinstance(found.start, datetime)
    assert (found.start.tzinfo, found.start.hour) == (UTC, utc)


@pytest.mark.parametrize(
    ("start", "zone"),
    [
        ("DTSTART;TZID=Asia/Bangkok:20261214T100000", "Asia/Bangkok"),
        ("DTSTART;TZID=W. Europe Standard Time:20260701T100000", "+02:00"),
        ("DTSTART;TZID=W. Europe Standard Time:20261214T100000", "+01:00"),
        ("DTSTART;TZID=Nowhere:20261214T100000", None),
        ("DTSTART:20261214T100000Z", None),
        ("DTSTART;TZID=UTC:20261214T100000", None),
        ("DTSTART;TZID=Etc/UTC:20261214T100000", None),
        ("DTSTART;TZID=Europe/London:20261214T100000", "Europe/London"),
        ("DTSTART;TZID=Asia/Bangkok:20261214T100000Z", None),
        ("DTSTART:20261214T100000", None),
        ("DTSTART;VALUE=DATE;TZID=Asia/Bangkok:20261214", None),
    ],
)
def test_names_the_time_zone_an_event_was_written_in(start: str, zone: str | None) -> None:
    assert read(start, zones=OUTLOOK_ZONE).time_zone == zone


def test_a_time_in_a_zone_nobody_describes_is_left_out() -> None:
    assert read("DTSTART;TZID=Nowhere:20261214T100000").start is None
    assert read("DTSTART;TZID=../../etc/passwd:20261214T100000").start is None


def test_whole_days_end_on_their_last_day() -> None:
    found = read("DTSTART;VALUE=DATE:20261224\nDTEND;VALUE=DATE:20261227")
    assert (found.all_day, found.start, found.last_day) == (
        True,
        date(2026, 12, 24),
        date(2026, 12, 26),
    )
    assert read("DTSTART;VALUE=DATE:20261224").last_day == date(2026, 12, 24)


def test_an_end_may_be_a_duration() -> None:
    found = read("DTSTART:20261214T100000Z\nDURATION:PT1H30M")
    assert found.end == datetime(2026, 12, 14, 11, 30, tzinfo=UTC)
    assert read("DTSTART:99991231T100000Z\nDURATION:P9999W").end is None


def test_takes_the_series_before_a_date_of_it_that_differs() -> None:
    text = calendar("RECURRENCE-ID:20261221T100000Z\nSUMMARY:Moved")
    whole = "BEGIN:VEVENT\r\nUID:e1@example.org\r\nSUMMARY:All\r\nEND:VEVENT\r\n"
    both = parse_invite(text.replace("END:VCALENDAR", f"{whole}END:VCALENDAR"))
    assert both is not None
    assert (both.summary, both.one_of_series) == ("All", False)
    one = parse_invite(text)
    assert one is not None
    assert (one.one_of_series, one.occurrence) == (True, datetime(2026, 12, 21, 10, tzinfo=UTC))


@pytest.mark.parametrize(
    ("method", "event", "expected", "cancelled"),
    [
        ("CANCEL", "SUMMARY:x", "cancel", True),
        ("REQUEST", "STATUS:CANCELLED", "request", True),
        ("REPLY", "ATTENDEE;PARTSTAT=DECLINED:mailto:bo@example.org", "reply", False),
        ("PUBLISH", "SUMMARY:x", "other", False),
    ],
)
def test_says_what_the_message_does(
    method: str, event: str, expected: str, cancelled: bool
) -> None:
    found = read(event, method=method)
    assert (found.method, found.cancelled) == (expected, cancelled)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "hello",
        "BEGIN:VCALENDAR\r\nEND:VCALENDAR",
        "BEGIN:VEVENT\r\nEND:VEVENT",
        "END:VCALENDAR\r\nEND:X\r\n:::\r\n;;=\r\n",
        "BEGIN:VCALENDAR\r\n" + "BEGIN:X\r\n" * 5000,
    ],
)
def test_what_holds_no_event_has_no_invitation(text: str) -> None:
    assert parse_invite(text) is None


@pytest.mark.parametrize(
    "line",
    [
        "DTSTART:20261399T990000Z",
        "DTSTART:99999999",
        "DTSTART;TZID=Asia/Tokyo:00010101T000000",
        "DTSTART:00010101T000000Z\nDTEND:0",
        "DTSTART:20261214T100000Z\nDURATION:-PT1H",
        "RRULE:FREQ=SECONDLY",
        "RRULE:FREQ=WEEKLY;INTERVAL=-4",
        "SEQUENCE:lots",
        "ORGANIZER:mailto:",
        'ORGANIZER;CN="open:mailto:a@example.org',
    ],
)
def test_never_raises_on_what_it_cannot_read(line: str) -> None:
    invite_text(read(line), "Europe/Rome")


def test_a_zone_described_with_nonsense_gives_no_time() -> None:
    zone = (
        "BEGIN:VTIMEZONE\nTZID:Odd\nBEGIN:STANDARD\nDTSTART:16010101T000000\nTZOFFSETTO:+9900\n"
        "RRULE:FREQ=YEARLY;BYMONTH=77;BYDAY=9XX\nEND:STANDARD\nEND:VTIMEZONE\n"
    )
    assert read("DTSTART;TZID=Odd:20261214T100000", zones=zone).start is None


def test_the_text_a_model_reads() -> None:
    found = read(
        "SUMMARY:Planning\u202e\n"
        "LOCATION:Room 2\n"
        "DTSTART:20261214T090000Z\nDTEND:20261214T103000Z\n"
        "RRULE:FREQ=DAILY\n"
        "ORGANIZER;CN=Ana:mailto:ana@example.org\n"
        "ATTENDEE;PARTSTAT=TENTATIVE:mailto:bo@example.org"
    )
    assert invite_text(found, "Europe/Rome") == (
        "Invitation: Planning\n"
        "When: 2026-12-14 10:00 to 11:30\n"
        "Repeats: daily\n"
        "Where: Room 2\n"
        "Organizer: Ana <ana@example.org>\n"
        "Invited: bo@example.org (tentative)"
    )
    days = read("DTSTART;VALUE=DATE:20261224\nDTEND;VALUE=DATE:20261227", method="CANCEL")
    assert invite_text(days, "UTC") == (
        "Cancelled event: (no title)\nWhen: 2026-12-24 to 2026-12-26 (all day)"
    )


def test_reads_no_further_than_components_nested_too_deep() -> None:
    # Each END looks through every component open: unbounded, one mail took half a minute.
    event = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Planning\n"
    found = parse_invite(event + "BEGIN:X\n" * 16_000 + "SUMMARY:Never read\n" + "END:Y\n" * 16_000)
    assert found is not None
    assert found.summary == "Planning"
    after = event + "END:VEVENT\n" + "BEGIN:X\n" * 3 + "END:X\n" * 3 + "BEGIN:VEVENT\nEND:VEVENT\n"
    assert parse_invite(after) is not None


ACCOUNT = AccountConfig.model_validate(
    {
        "id": 1,
        "login": "bo@example.org",
        "send_mode": "direct",
        "auth": {"type": "password"},
        "imap": {"host": "imap.example.org", "port": 993, "tls": "implicit"},
        "smtp": {"host": "smtp.example.org", "port": 465, "tls": "implicit"},
        "identities": [
            {"address": "me@example.org", "name": "Me", "default": True},
            {"address": "bo@example.org", "name": 'Bo "B" R'},
        ],
    }
)
ORIGINAL = Original(
    ref=MessageRef(1, "INBOX", 1, 1),
    message_id="<inv@example.org>",
    subject="Invitation",
    addressed=Addressed(to=("bo@example.org",)),
)
ASKED = (
    "SEQUENCE:3\nSUMMARY:Planning\\, part 1\nDTSTART;TZID=Europe/Rome:20261214T100000\n"
    "ORGANIZER;CN=Ana:mailto:ana@example.org\n"
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:Bo@Example.org"
)


def answered(event: str, answer: Answer = "accepted", **more: Any) -> tuple[MessageInput, str]:
    """The message answering `event`, and its calendar part's lines unfolded."""
    at = datetime(2026, 12, 10, 8, tzinfo=UTC)
    message = invite_answer(ACCOUNT, ORIGINAL, read(event), answer, at=at, **more)
    assert message.calendar is not None
    return message, message.calendar.content.replace("\r\n ", "")


def test_an_answer_goes_to_the_organizer_from_the_identity_invited() -> None:
    message, calendar = answered(ASKED, comment="See you,\nBo")
    assert message.sender == Mailbox("bo@example.org", 'Bo "B" R')
    assert message.to == (Mailbox("ana@example.org", "Ana"),)
    assert message.subject == "Accepted: Planning, part 1"
    assert message.text == (
        'Bo "B" R accepted this invitation.\n\nPlanning, part 1\n\nSee you,\nBo\n'
    )
    assert message.in_reply_to == "<inv@example.org>"
    assert calendar.split("\r\n") == [
        "BEGIN:VCALENDAR",
        "PRODID:-//Mailroom//Mailroom//EN",
        "VERSION:2.0",
        "METHOD:REPLY",
        "BEGIN:VEVENT",
        "UID:e1@example.org",
        "DTSTAMP:20261210T080000Z",
        "SEQUENCE:3",
        "DTSTART:20261214T090000Z",
        'ORGANIZER;CN="Ana":mailto:ana@example.org',
        'ATTENDEE;PARTSTAT=ACCEPTED;CN="Bo B R":mailto:Bo@Example.org',
        "SUMMARY:Planning\\, part 1",
        "COMMENT:See you\\,\\nBo",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
    ]


def test_an_answer_reads_back_and_its_lines_are_folded() -> None:
    title = "\u00e8" * 120
    message, _ = answered(ASKED.replace("Planning", title), "declined")
    assert message.calendar is not None
    assert max(len(line.encode()) for line in message.calendar.content.split("\r\n")) <= 75
    back = parse_invite(message.calendar.content)
    assert back is not None
    assert (back.method, back.summary) == ("reply", f"{title}, part 1")
    assert [p.answer for p in back.people] == ["declined"]


def test_an_answer_names_the_one_date_it_is_about() -> None:
    _, calendar = answered(f"{ASKED}\nRECURRENCE-ID;TZID=Europe/Rome:20261214T100000", "tentative")
    assert "\r\nRECURRENCE-ID:20261214T090000Z\r\n" in calendar
    _, days = answered(
        "DTSTART;VALUE=DATE:20261224\nRECURRENCE-ID;VALUE=DATE:20261224\n"
        "ORGANIZER:mailto:ana@example.org"
    )
    assert "\r\nRECURRENCE-ID;VALUE=DATE:20261224\r\n" in days


def test_one_not_listed_answers_as_the_identity_the_message_was_sent_to() -> None:
    message, calendar = answered("ORGANIZER:mailto:ana@example.org")
    assert message.sender.address == "bo@example.org"
    assert "mailto:bo@example.org" in calendar
    assert message.subject == "Accepted: Invitation"


@pytest.mark.parametrize(
    ("method", "event"),
    [
        ("CANCEL", ASKED),
        ("PUBLISH", ASKED),
        ("REPLY", ASKED),
        ("REQUEST", f"{ASKED}\nSTATUS:CANCELLED"),
        ("REQUEST", "SUMMARY:No organizer"),
        ("REQUEST", "ORGANIZER:mailto:not an address@x"),
        ("REQUEST", "ORGANIZER:mailto:ana@example.org%0D%0ABcc: x@example.org"),
        # The account organizes it itself.
        ("REQUEST", "ORGANIZER:mailto:ME@example.org"),
        # An answer would be taken for the whole series.
        ("REQUEST", f"{ASKED}\nRECURRENCE-ID;TZID=Nowhere:20261214T100000"),
    ],
)
def test_what_takes_no_answer_is_refused(method: str, event: str) -> None:
    invite = read(event, method=method)
    assert answering_identity(ACCOUNT, invite, ORIGINAL.addressed) is None
    with pytest.raises(MailError, match="takes no answer"):
        invite_answer(ACCOUNT, ORIGINAL, invite, "accepted")


def test_an_answer_is_composed_as_an_alternative_calendars_read() -> None:
    message, _ = answered(ASKED)
    sent = message_from_bytes(compose(message).wire, policy=policy.default)
    assert sent.get_content_type() == "multipart/alternative"
    text, calendar = sent.iter_parts()
    assert text.get_content_type() == "text/plain"
    assert calendar.get_content_type() == "text/calendar"
    assert calendar["Content-Type"].params["method"] == "REPLY"
    assert calendar.get_content_disposition() is None
    content = calendar.get_payload(decode=True)
    assert message.calendar is not None
    assert content == message.calendar.content.encode()
