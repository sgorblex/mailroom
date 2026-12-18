"""Every message a search matches (*select all matching*): counting them, which changes nothing,
and flagging, tagging, moving or trashing them, a batch a call, with the count the user
confirmed."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from mailroom.api.deps import Context, CurrentUser, DbSession
from mailroom.api.routes.mail._shared import MatchRequest, mail_router
from mailroom.api.routes.mail.organize import GroupOutcome
from mailroom.api.routes.mail.read import SourceFailure
from mailroom.api.token_access import open_to_tokens
from mailroom.database import release_connection
from mailroom.mail import service, tags
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import (
    MAX_TAGS,
    BulkAction,
    BulkFlag,
    BulkMove,
    BulkTag,
    BulkTrash,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


class FlagAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["flag"]
    seen: bool | None = None
    flagged: bool | None = None
    handled: bool | None = None


class MoveAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["move"]
    folder: Annotated[str, Field(min_length=1, max_length=service.MAX_FOLDER)]


class TrashAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["trash"]


TagIds = Annotated[
    list[Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]], Field(max_length=MAX_TAGS)
]


class TagAction(BaseModel):
    """Puts the user's tags ``add`` (ids) on the messages and takes ``remove`` off."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["tag"]
    add: TagIds = Field(default_factory=list)
    remove: TagIds = Field(default_factory=list)


AnyAction = FlagAction | MoveAction | TrashAction | TagAction
Action = Annotated[AnyAction, Field(discriminator="kind")]


def _action(db: Session, user_id: int, action: AnyAction) -> BulkAction:
    """As mailroom-core takes it: a tag change's tags by keyword, ``tag_not_found`` for one that
    is not the user's."""
    if isinstance(action, FlagAction):
        return BulkFlag(seen=action.seen, flagged=action.flagged, handled=action.handled)
    if isinstance(action, MoveAction):
        return BulkMove(action.folder)
    if isinstance(action, TagAction):
        add = tuple(tags.keywords_of(db, user_id, action.add))
        return BulkTag(add, tuple(tags.keywords_of(db, user_id, action.remove)))
    return BulkTrash()


class CountRequest(MatchRequest):
    action: Action | None = None
    """Count only the messages it would change: those a flag change has not set yet."""


class BulkRequest(MatchRequest):
    action: Action
    expected: Annotated[StrictInt, Field(ge=0, le=service.BULK_MAX)]
    """The count the user confirmed, of what remains: the first count's, then each answer's
    ``remaining``."""


class MatchCount(BaseModel):
    total: int
    failures: list[SourceFailure]


class BulkAnswer(BaseModel):
    done: int
    remaining: int
    """What the next call's ``expected`` is: 0 once every message is done."""
    results: list[GroupOutcome]
    failures: list[SourceFailure]


@mail_router.post("/messages/count")
@open_to_tokens("mail_organize")
def count(request: CountRequest, ctx: Context, db: DbSession, user: CurrentUser) -> MatchCount:
    query = request.filtered_query(db, user.id)
    action = None if request.action is None else _action(db, user.id, request.action)
    release_connection(db)
    matching = service.count_matching(
        ctx,
        user.id,
        request.account,
        request.folder,
        query,
        subfolders=request.subfolders,
        action=action,
        sources=request.searched_sources(),
        via=ctx.origin.via,
    )
    return MatchCount(
        total=matching.total,
        failures=[SourceFailure.of(failure) for failure in matching.failures],
    )


@mail_router.post("/messages/bulk")
@open_to_tokens("mail_organize")
def bulk(request: BulkRequest, ctx: Context, db: DbSession, user: CurrentUser) -> BulkAnswer:
    query = request.filtered_query(db, user.id)
    action = _action(db, user.id, request.action)
    held = tags.tags_of(db, user.id)
    release_connection(db)
    result = service.act_on_matching(
        ctx,
        user.id,
        request.account,
        request.folder,
        query,
        action,
        expected=request.expected,
        subfolders=request.subfolders,
        sources=request.searched_sources(),
        origin=ctx.origin,
    )
    return BulkAnswer(
        done=result.done,
        remaining=result.remaining,
        results=[GroupOutcome.of(group, held) for group in result.groups],
        failures=[SourceFailure.of(failure) for failure in result.failures],
    )
