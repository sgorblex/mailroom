"""Date-based email filtering criteria."""

from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Final, Literal, get_args

from mailroom_core.filters import clock
from mailroom_core.filters.criteria.criterion import Criterion
from mailroom_core.filters.query import IMAPQuery, Q
from mailroom_core.filters.spec.nodes import DATE, as_date, codecs

if TYPE_CHECKING:
    from mailroom_core.filters.message import Message


class OlderThan(Criterion):
    """Matches messages older than the given date."""

    spec_type = "older_than"
    spec_codecs = codecs(cutoff_date=DATE)

    def __init__(self, cutoff_date: date | datetime | str) -> None:
        """Initialize an OlderThan criterion.

        Args:
            cutoff_date: Date to compare against. Can be a datetime.date, datetime.datetime, or
                         a string in format 'DD-MMM-YYYY' (e.g., '01-Jan-2025').

        """
        cutoff_date = as_date(cutoff_date)
        self.cutoff_date = cutoff_date
        super().__init__(
            lambda msg: _sent_before(msg, cutoff_date),
            imap_query=_sent_before_query(cutoff_date),
            is_efficient=True,
        )


MAX_DAYS = 36500
"""Largest ``OlderThanDays`` age: a century, so the cutoff stays a four-digit-year IMAP date."""


class OlderThanDays(Criterion):
    """Matches messages sent before the day that was ``days`` days before the run's date.

    Relative to when it runs, not when it is built: ``OlderThanDays(30)`` in a rule that runs
    every day always means "sent more than 30 whole days before the day it runs" (calendar days,
    like IMAP ``SENTBEFORE``). ``days=0`` means sent before today. Today is the run's time zone's
    (`Folder.run`'s ``time_zone``), else the machine's.
    """

    spec_type = "older_than_days"

    def __init__(self, days: int) -> None:
        """Initialize an OlderThanDays criterion.

        Args:
            days: Age in days, an integer from 0 to MAX_DAYS.

        Raises:
            TypeError: days is not an int.
            ValueError: days is negative or above MAX_DAYS.

        """
        if isinstance(days, bool) or not isinstance(days, int):
            raise TypeError(f"days must be an int, got {type(days).__name__}")
        if not 0 <= days <= MAX_DAYS:
            raise ValueError(f"days must be between 0 and {MAX_DAYS}, got {days}")
        self.days = days

        def cutoff() -> date:
            return _today() - timedelta(days=days)

        super().__init__(
            lambda msg: _sent_before(msg, cutoff()),
            imap_query=IMAPQuery(IMAPQuery.Deferred(lambda: _sent_before_query(cutoff()))),
            is_efficient=True,
        )


AgeUnit = Literal["minutes", "hours"]
"""The units `OlderThanAge` counts in."""

MAX_AGE_AMOUNT: Final = 100_000
"""Largest ``OlderThanAge`` amount, in either unit (100,000 hours is over eleven years)."""

_UNIT_SPAN: Final[dict[AgeUnit, timedelta]] = {
    "minutes": timedelta(minutes=1),
    "hours": timedelta(hours=1),
}


class OlderThanAge(Criterion):
    """Matches messages sent more than ``amount`` minutes or hours before the run.

    Relative to when it runs, as `OlderThanDays` is, but to the minute rather than the calendar
    day, and in UTC whatever the run's time zone: the age is the time the message is checked less
    its Date. IMAP searches whole days only, so the
    server's search (``SENTBEFORE``) only narrows the candidates, by the cutoff's UTC date plus two
    days (a Date's own day is at most a day either side of its UTC one), and the exact age is
    checked on the fetched headers. A message without a Date never matches.
    """

    spec_type = "older_than_age"

    def __init__(self, amount: int, unit: AgeUnit) -> None:
        """Initialize an OlderThanAge criterion.

        Args:
            amount: Age, an integer from 1 to MAX_AGE_AMOUNT.
            unit: ``minutes`` or ``hours``.

        Raises:
            TypeError: amount is not an int.
            ValueError: amount is out of range, or unit is not one of the units.

        """
        if isinstance(amount, bool) or not isinstance(amount, int):
            raise TypeError(f"amount must be an int, got {type(amount).__name__}")
        if not 1 <= amount <= MAX_AGE_AMOUNT:
            raise ValueError(f"amount must be between 1 and {MAX_AGE_AMOUNT}, got {amount}")
        if unit not in get_args(AgeUnit):
            raise ValueError(f"unit must be one of {', '.join(get_args(AgeUnit))}, got {unit!r}")
        self.amount = amount
        self.unit = unit
        age = _UNIT_SPAN[unit] * amount

        def cutoff() -> datetime:
            return _now() - age

        def older(msg: Message) -> bool:
            sent = msg.parsed.date
            return sent is not None and sent < cutoff()

        super().__init__(
            older,
            imap_query=IMAPQuery(
                IMAPQuery.Deferred(lambda: _sent_before_query(cutoff().date() + timedelta(days=2)))
            ),
        )


def _today() -> date:
    return clock.today()


def _now() -> datetime:
    return datetime.now(UTC)


def _sent_before_query(cutoff: date) -> IMAPQuery:
    # A date, which core writes as IMAP does (`01-Mar-2026`) in any locale.
    return Q(("SENTBEFORE", cutoff))


def _sent_before(msg: Message, cutoff: date) -> bool:
    sent = msg.parsed.date
    return sent is not None and sent.date() < cutoff
