"""The user's filter suggestions (``docs/requirements/filters.md``, *Suggestions*): listed,
accepted, dismissed. Only the signed-in user's own: another user's id is a 404."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Response
from pydantic import BaseModel, ConfigDict, Field

from mailroom.api.deps import Context, CurrentUser, DbSession
from mailroom.api.token_access import open_to_tokens
from mailroom.suggestions import service
from mailroom.suggestions.service import Accepted, SuggestionOut
from mailroom_core.config import MAX_SAFE_INTEGER

suggestions_router = APIRouter(prefix="/suggestions")

SuggestionId = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]


class AcceptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rule_set_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | None = None
    """For a new filter: the rule set on the suggestion's folder to add it to; without one, a new
    disabled *Automatic* rule set there."""


class AcceptedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filter_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]


class DismissRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    every_action: bool = False
    """*Never for this sender*: its keys for every action."""


def _private(response: Response) -> None:
    # Addresses of the user's correspondents: kept out of shared caches, as the mail routes are.
    response.headers["Cache-Control"] = "private, no-store"


@suggestions_router.get("")
@open_to_tokens("filters_read")
def list_suggestions(
    ctx: Context, db: DbSession, user: CurrentUser, response: Response
) -> list[SuggestionOut]:
    _private(response)
    return service.suggestions(db, user.id, ctx.reach.account_ids)


@suggestions_router.get("/{suggestion_id}")
@open_to_tokens("filters_read")
def read_suggestion(
    suggestion_id: SuggestionId, ctx: Context, db: DbSession, user: CurrentUser, response: Response
) -> SuggestionOut:
    _private(response)
    return service.suggestion(ctx, db, user.id, suggestion_id)


@suggestions_router.post("/{suggestion_id}/accept")
@open_to_tokens("filters_write")
def accept_suggestion(
    suggestion_id: SuggestionId,
    body: AcceptRequest,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> Accepted:
    return service.accept(
        ctx,
        db,
        user.id,
        suggestion_id,
        body.rule_set_id,
        via=ctx.origin.via,
        disabled_only=ctx.origin.agent,
    )


@suggestions_router.post("/{suggestion_id}/accepted", status_code=204)
def suggestion_accepted(
    suggestion_id: SuggestionId, body: AcceptedRequest, db: DbSession, user: CurrentUser
) -> None:
    service.accepted(db, user.id, suggestion_id, body.filter_id)


@suggestions_router.post("/{suggestion_id}/dismiss", status_code=204)
@open_to_tokens("filters_write")
def dismiss_suggestion(
    suggestion_id: SuggestionId,
    body: DismissRequest,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> None:
    service.dismiss(
        db, user.id, suggestion_id, ctx.reach.account_ids, every_action=body.every_action
    )


class Offered(BaseModel):
    claimed: bool
    """This call was the first: its browser offers the suggestion, no other does."""


@suggestions_router.post("/{suggestion_id}/offered")
def suggestion_offered(suggestion_id: SuggestionId, db: DbSession, user: CurrentUser) -> Offered:
    return Offered(claimed=service.offered(db, user.id, suggestion_id))
