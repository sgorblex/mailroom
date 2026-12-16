"""A held send's mark on the message list (``service.ScheduledMarks``, ``MessagePage.of``): the
draft's own row by its Message-ID, the conversation it answers by that conversation's key."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from mailroom.api.routes.mail.read import MessagePage
from mailroom.mail import service
from mailroom_core.mail import MessageRef, MessageSummary, format_ref

SOON = datetime(2026, 12, 16, 9, 0, tzinfo=UTC)


def summary(uid: int, message_id: str | None, folder: str = "INBOX") -> MessageSummary:
    return MessageSummary(
        ref=format_ref(MessageRef(1, folder, 7, uid)),
        account=1,
        folder=folder,
        uid=uid,
        uid_validity=7,
        date=SOON,
        received=SOON,
        sender=(),
        subject="The plan",
        flags=frozenset(),
        has_attachments=False,
        preview=None,
        size=10,
        message_id=message_id,
    )


def conversation(ref: str, key: tuple[int, str] | None) -> service.Conversation:
    return service.Conversation(
        count=2,
        unread=0,
        participants=("Ann",),
        has_attachments=False,
        flagged=False,
        refs=(ref,),
        key=key,
    )


MARKS = service.ScheduledMarks(
    by_message_id={"<draft@example.org>": service.ScheduledMark(send_at=SOON, failed=False)},
    by_thread={
        (1, "<plan@example.org>"): service.ScheduledMark(
            send_at=SOON + timedelta(hours=1), failed=True
        )
    },
)


def test_a_held_draft_and_the_conversation_it_answers_are_marked() -> None:
    draft = summary(3, "<draft@example.org>", "Drafts")
    plan, lunch = summary(1, "<plan@example.org>"), summary(2, "<lunch@example.org>")
    page = service.ConversationPage(
        messages=(plan, lunch),
        next_cursor=None,
        conversations=(
            conversation(plan.ref, (1, "<plan@example.org>")),
            conversation(lunch.ref, (1, "<lunch@example.org>")),
        ),
    )

    answer = MessagePage.of(page, MARKS)

    assert [item.scheduled for item in answer.messages] == [None, None]
    assert answer.conversations is not None
    marked, unmarked = answer.conversations
    assert marked.scheduled is not None
    assert (marked.scheduled.send_at, marked.scheduled.failed) == (SOON + timedelta(hours=1), True)
    assert unmarked.scheduled is None
    [drafted] = MessagePage.of(
        service.IndexPage(messages=(draft,), next_cursor=None), MARKS
    ).messages
    assert drafted.scheduled is not None
    assert (drafted.scheduled.send_at, drafted.scheduled.failed) == (SOON, False)


def test_without_marks_nothing_is_marked() -> None:
    draft = summary(3, "<draft@example.org>", "Drafts")
    page = service.ConversationPage(
        messages=(draft,),
        next_cursor=None,
        conversations=(conversation(draft.ref, (1, "<plan@example.org>")),),
    )

    answer = MessagePage.of(page)

    assert answer.messages[0].scheduled is None
    assert answer.conversations is not None
    assert answer.conversations[0].scheduled is None
    assert MARKS.of_message(None) is None
    assert MARKS.of_thread(None) is None


def test_marks_that_cannot_be_read_leave_the_list_unmarked() -> None:
    """Only a mark: a database that fails here must not fail the list it decorates."""

    class Unreachable:
        reach = None

        def session_maker(self) -> None:
            raise RuntimeError("database down")

    assert service.scheduled_marks(Unreachable(), 1) is service.NO_MARKS  # type: ignore[arg-type]
