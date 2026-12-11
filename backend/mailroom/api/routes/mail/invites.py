"""Calendar invitations that come by mail, as a message's read shows them."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Final, Literal

from pydantic import BaseModel

from mailroom_core.mail import moment_in

if TYPE_CHECKING:
    from mailroom_core.mail import Invite, InviteMoment, InvitePerson

MAX_PEOPLE: Final = 50
"""Invited people a read lists."""


class Person(BaseModel):
    name: str
    address: str
    answer: Literal["accepted", "tentative", "declined"] | None
    """What they answered, as the sender has it."""

    @classmethod
    def of(cls, person: InvitePerson) -> Person:
        return cls(name=person.name or "", address=person.address, answer=person.answer)


class RepeatRule(BaseModel):
    frequency: Literal["daily", "weekly", "monthly", "yearly"]
    every: int


def _moment(moment: InviteMoment | None, zone: str) -> str | None:
    if moment is None:
        return None
    if not isinstance(moment, datetime):
        return moment.isoformat()
    return moment_in(moment, zone).isoformat()


class InviteInfo(BaseModel):
    """The event a message invites to, cancels or answers: the sender's words."""

    method: Literal["request", "cancel", "reply", "other"]
    summary: str
    location: str
    all_day: bool
    start: str | None
    """An instant, or with ``all_day`` a day; null when its time could not be told."""
    end: str | None
    """Likewise; with ``all_day`` the last day."""
    repeats: RepeatRule | None
    one_of_series: bool
    """About one date of a repeating event only."""
    organizer: Person | None
    people: list[Person]
    """The first ``MAX_PEOPLE`` invited."""
    people_count: int
    cancelled: bool

    @classmethod
    def of(cls, invite: Invite, zone: str) -> InviteInfo:
        """``invite`` for a reader in the time zone ``zone``."""
        repeats = invite.repeats
        end = invite.last_day if invite.all_day else invite.end
        return cls(
            method=invite.method,
            summary=invite.summary,
            location=invite.location,
            all_day=invite.all_day,
            start=_moment(invite.start, zone),
            end=_moment(end, zone),
            repeats=None
            if repeats is None
            else RepeatRule(frequency=repeats.frequency, every=repeats.every),
            one_of_series=invite.one_of_series,
            organizer=None if invite.organizer is None else Person.of(invite.organizer),
            people=[Person.of(person) for person in invite.people[:MAX_PEOPLE]],
            people_count=len(invite.people),
            cancelled=invite.cancelled,
        )
