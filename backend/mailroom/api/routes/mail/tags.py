"""Tags (``docs/requirements/tags.md``): listing the user's, making, renaming, colouring, ordering
and deleting them, and tagging and untagging messages."""

from __future__ import annotations

from typing import Annotated, Self, cast

from fastapi import Path
from pydantic import BaseModel, ConfigDict, Field, model_validator

from mailroom.api.deps import Context, CurrentUser, DbSession
from mailroom.api.routes.mail._shared import mail_router
from mailroom.api.routes.mail.organize import OrganizeAnswer, RefsRequest, organize_answer
from mailroom.api.token_access import open_to_tokens
from mailroom.mail import service, tags
from mailroom.mail.tags import Colour
from mailroom.models import Tag
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import MAX_TAG_NAME, MAX_TAGS

TagId = Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]
TagPath = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]
TagName = Annotated[str, Field(min_length=1, max_length=MAX_TAG_NAME)]


class TagOut(BaseModel):
    id: int
    name: str
    colour: Colour
    keyword: str
    """The IMAP keyword the tag is kept as, which filters name it by."""
    position: int

    @classmethod
    def of(cls, row: Tag) -> TagOut:
        return cls(
            id=row.id,
            name=row.name,
            colour=cast("Colour", row.colour),  # the table's check holds it to the palette
            keyword=row.keyword,
            position=row.position,
        )


class TagCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: TagName
    colour: Colour


class TagChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: TagName | None = None
    colour: Colour | None = None


class TagOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[TagId] = Field(max_length=tags.MAX_USER_TAGS)
    """Every one of the user's tags, each once, in the new order."""


class TagRequest(RefsRequest):
    add: list[TagId] = Field(default_factory=list, max_length=MAX_TAGS)
    remove: list[TagId] = Field(default_factory=list, max_length=MAX_TAGS)

    @model_validator(mode="after")
    def _some_once(self) -> Self:
        both = [*self.add, *self.remove]
        if not both:
            raise ValueError("give a tag to add or remove")
        if len(set(both)) < len(both):
            raise ValueError("each tag is added or removed once")
        return self


@mail_router.get("/tags")
@open_to_tokens("mail_read", "mail_organize")
def list_tags(db: DbSession, user: CurrentUser) -> list[TagOut]:
    """The user's tags, in their order."""
    return [TagOut.of(row) for row in tags.tags_of(db, user.id)]


@mail_router.post("/tags", status_code=201)
def create_tag(request: TagCreate, db: DbSession, user: CurrentUser) -> TagOut:
    return TagOut.of(tags.create(db, user.id, request.name, request.colour))


@mail_router.put("/tags/order")
def reorder_tags(request: TagOrder, db: DbSession, user: CurrentUser) -> list[TagOut]:
    return [TagOut.of(row) for row in tags.reorder(db, user.id, request.ids)]


@mail_router.patch("/tags/{tag_id}")
def change_tag(tag_id: TagPath, request: TagChange, db: DbSession, user: CurrentUser) -> TagOut:
    """Renames or recolours the tag; the keyword and label it is kept as stay."""
    return TagOut.of(tags.change(db, user.id, tag_id, name=request.name, colour=request.colour))


@mail_router.delete("/tags/{tag_id}", status_code=204)
def delete_tag(tag_id: TagPath, db: DbSession, user: CurrentUser) -> None:
    """Deletes the tag from the user's list; the mail keeps it. ``tag_in_use`` while a filter
    names it."""
    tags.remove(db, user.id, tag_id)


@mail_router.post("/messages/tag")
@open_to_tokens("mail_organize")
def tag_messages(request: TagRequest, ctx: Context, user: CurrentUser) -> OrganizeAnswer:
    """Tags and untags the messages, each one's flags and tags read back."""
    result = service.tag(
        ctx, user.id, request.refs, add=request.add, remove=request.remove, origin=ctx.origin
    )
    return organize_answer(result, tags=tags.read_tags(ctx, user.id))
