"""Calendar invitations that come by mail, as a message's read shows them, and the user's answer
to one."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Final, Literal

from pydantic import BaseModel, ConfigDict, Field

from mailroom.api.deps import Context, CurrentUser
from mailroom.api.routes.mail._shared import _COMPOSE_ID, Ref, mail_router
from mailroom.mail import service
from mailroom_core.mail import moment_in

if TYPE_CHECKING:
    from mailroom_core.mail import Invite, InviteMoment, InvitePerson, Mailbox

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
    time_zone: str | None
    """The zone the event was written in, an IANA name or an offset (``+07:00``); null when it
    names none."""
    repeats: RepeatRule | None
    one_of_series: bool
    """About one date of a repeating event only."""
    organizer: Person | None
    people: list[Person]
    """The first ``MAX_PEOPLE`` invited."""
    people_count: int
    cancelled: bool
    answers_as: str | None
    """The identity ``POST …/invite/answer`` would answer from; null when it takes no answer."""
    answered: Literal["accepted", "tentative", "declined"] | None
    """What that identity answered, as the sender had it: not an answer sent since."""

    @classmethod
    def of(cls, invite: Invite, me: Mailbox | None, zone: str) -> InviteInfo:
        """``invite`` for a reader in the time zone ``zone`` who answers as ``me``."""
        repeats = invite.repeats
        mine = None
        if me is not None:
            mine = next((p for p in invite.people if p.address.lower() == me.address), None)
        end = invite.last_day if invite.all_day else invite.end
        return cls(
            method=invite.method,
            summary=invite.summary,
            location=invite.location,
            all_day=invite.all_day,
            start=_moment(invite.start, zone),
            end=_moment(end, zone),
            time_zone=invite.time_zone,
            repeats=None
            if repeats is None
            else RepeatRule(frequency=repeats.frequency, every=repeats.every),
            one_of_series=invite.one_of_series,
            organizer=None if invite.organizer is None else Person.of(invite.organizer),
            people=[Person.of(person) for person in invite.people[:MAX_PEOPLE]],
            people_count=len(invite.people),
            cancelled=invite.cancelled,
            answers_as=None if me is None else me.address,
            answered=None if mine is None else mine.answer,
        )


class AnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: Literal["accepted", "tentative", "declined"]
    answer_id: Annotated[str, Field(pattern=_COMPOSE_ID)]


class AnswerAccepted(BaseModel):
    send_id: str


@mail_router.post("/messages/{ref}/invite/answer", status_code=202)
def answer_invite(
    ref: Ref, request: AnswerRequest, ctx: Context, user: CurrentUser
) -> AnswerAccepted:
    """The user's answer, sent by mail to the event's organizer; the send is followed as any
    other. ``answer_id`` is the click's: the same one again answers the send it made."""
    send = service.answer_invite(ctx, user.id, ref, request.answer, request.answer_id)
    return AnswerAccepted(send_id=send.send_id)
