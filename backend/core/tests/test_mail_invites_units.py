"""Calendar invitations read from mail (``mail.invites``): the senders' own forms, and nonsense."""

from datetime import UTC, date, datetime

import pytest

from mailroom_core.mail import (
    Invite,
    InvitePerson,
    Repeats,
    parse_invite,
)
from mailroom_core.mail.invites import invite_text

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
