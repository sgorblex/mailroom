"""The organize routes, which change folders and flags of batches of refs: move (to another of
the user's accounts too), archive, junk (report spam), trash and flag."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from mailroom.api.deps import Context, CurrentUser
from mailroom.api.routes.mail._shared import BatchRef, mail_router
from mailroom.api.token_access import open_to_tokens
from mailroom.errors import mail_refusal
from mailroom.mail import service
from mailroom.mail.tags import ids_of, read_tags
from mailroom_core.config import MAX_SAFE_INTEGER

if TYPE_CHECKING:
    from collections.abc import Sequence

    from mailroom.models import Tag
    from mailroom_core.mail import FlagState, GroupResult, OrganizeResult


class RefsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    refs: Annotated[list[BatchRef], Field(min_length=1, max_length=service.MAX_REFS)]


Folder = Annotated[str, Field(min_length=1, max_length=service.MAX_FOLDER)]


class ViewRefsRequest(RefsRequest):
    source_folder: Folder | None = None
    """The folder the user acted from (INBOX or a label's): a Gmail All Mail ref is acted on
    there, so that it leaves that view only. Ignored for other accounts."""
    source_folders: Annotated[dict[BatchRef, Folder], Field(max_length=service.MAX_REFS)] | None = (
        None
    )
    """Each ref's own folder it was listed under (a row's ``listed_folder``), over
    ``source_folder``: a view or a search over several folders lists each Gmail row under its
    label's. Every key is one of ``refs``."""

    @model_validator(mode="after")
    def _sources_of_refs(self) -> Self:
        if self.source_folders is not None and not set(self.source_folders) <= set(self.refs):
            raise ValueError("source_folders names a ref that refs does not")
        return self


class MoveRequest(ViewRefsRequest):
    folder: Folder


class MoveToAccountRequest(RefsRequest):
    folder: Folder
    account: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]
    """Another of the user's accounts than any ref's."""
    removal: Literal["trash", "delete"]
    """What becomes of the originals once copied: to their account's Trash, or deleted for
    good."""


class FlagRequest(RefsRequest):
    seen: bool | None = None
    flagged: bool | None = None
    handled: bool | None = None
    """The Handled mark, as each account keeps it: ``unsupported`` where its server cannot."""


class MessageFlags(BaseModel):
    ref: str
    seen: bool | None
    flagged: bool | None
    handled: bool | None
    tags: list[int] | None
    """The ids of the user's tags it holds, in their order; None when they could not be read."""

    @classmethod
    def of(cls, state: FlagState, tags: Sequence[Tag] | None) -> MessageFlags:
        held = None if state.tags is None or tags is None else ids_of(tags, state.tags)
        return cls(
            ref=state.ref,
            seen=state.seen,
            flagged=state.flagged,
            handled=state.handled,
            tags=held,
        )


class GroupError(BaseModel):
    code: str
    message: str


class GroupOutcome(BaseModel):
    account: int
    folder: str
    ok: bool
    count: int
    new_refs: list[str] | None
    destination_account: int | None
    """On a move to another account, that account: ``new_refs`` are its."""
    junk: Literal["spam", "ham"] | None
    flags: list[MessageFlags]
    error: GroupError | None

    @classmethod
    def of(cls, group: GroupResult, tags: Sequence[Tag] | None = None) -> GroupOutcome:
        error = group.error
        return cls(
            account=group.account,
            folder=group.folder,
            ok=group.ok,
            count=group.count,
            new_refs=None if group.new_refs is None else list(group.new_refs),
            destination_account=group.destination_account,
            junk=group.junk,
            flags=[MessageFlags.of(state, tags) for state in group.flags],
            error=None if error is None else GroupError(code=error.code, message=error.message),
        )


class OrganizeAnswer(BaseModel):
    results: list[GroupOutcome]


def organize_answer(
    result: OrganizeResult, *, copies_answer: bool = False, tags: Sequence[Tag] | None = None
) -> OrganizeAnswer:
    """The groups' results, when one succeeded at least; else the first failure's refusal.
    ``copies_answer``: a failed group that made copies (``new_refs``) is answered too, so the
    client learns its messages are now in both places. ``tags``: the user's, which the flags
    read back name by id."""
    copied = copies_answer and any(group.new_refs for group in result.groups)
    if result.succeeded == 0 and not copied:
        error = next(group.error for group in result.groups if group.error is not None)
        raise mail_refusal(error.code, error.message)
    return OrganizeAnswer(results=[GroupOutcome.of(group, tags) for group in result.groups])


@mail_router.post("/messages/move")
@open_to_tokens("mail_organize")
def move(request: MoveRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    return organize_answer(
        service.move(
            ctx,
            user.id,
            request.refs,
            request.folder,
            source_folder=request.source_folder,
            source_folders=request.source_folders,
            origin=ctx.origin,
        )
    )


@mail_router.post("/messages/move-to-account")
@open_to_tokens("mail_transfer")
def move_to_account(
    request: MoveToAccountRequest, ctx: Context, user: CurrentUser
) -> OrganizeAnswer:
    return organize_answer(
        service.move_to_account(
            ctx,
            user.id,
            request.refs,
            request.account,
            request.folder,
            request.removal,
            origin=ctx.origin,
        ),
        copies_answer=True,
    )


@mail_router.post("/messages/archive")
@open_to_tokens("mail_organize")
def archive(request: ViewRefsRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    return organize_answer(
        service.archive(
            ctx,
            user.id,
            request.refs,
            source_folder=request.source_folder,
            source_folders=request.source_folders,
            origin=ctx.origin,
        )
    )


@mail_router.post("/messages/junk")
@open_to_tokens("mail_organize")
def junk(request: ViewRefsRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    return organize_answer(
        service.junk(
            ctx,
            user.id,
            request.refs,
            source_folder=request.source_folder,
            source_folders=request.source_folders,
            origin=ctx.origin,
        )
    )


@mail_router.post("/messages/trash")
@open_to_tokens("mail_organize")
def trash(request: ViewRefsRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    return organize_answer(
        service.trash(
            ctx,
            user.id,
            request.refs,
            source_folder=request.source_folder,
            source_folders=request.source_folders,
            origin=ctx.origin,
        )
    )


@mail_router.post("/messages/flag")
@open_to_tokens("mail_organize")
def flag(request: FlagRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    return organize_answer(
        service.flag(
            ctx,
            user.id,
            request.refs,
            seen=request.seen,
            flagged=request.flagged,
            handled=request.handled,
            origin=ctx.origin,
        ),
        tags=read_tags(ctx, user.id),
    )
