"""Saved texts (``docs/requirements/mail-client.md``, *Saved texts*): listing the user's, adding,
changing and removing them. The composer puts them in a message."""

from __future__ import annotations

from typing import Annotated

from fastapi import Path
from pydantic import BaseModel, ConfigDict, Field

from mailroom.api.deps import CurrentUser, DbSession
from mailroom.api.routes.mail._shared import mail_router
from mailroom.mail import saved_texts
from mailroom.models import SavedText
from mailroom_core.config import MAX_SAFE_INTEGER

SavedTextId = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]


class SavedTextOut(BaseModel):
    id: int
    name: str
    html: str
    text: str

    @classmethod
    def of(cls, row: SavedText) -> SavedTextOut:
        return cls(id=row.id, name=row.name, html=row.html, text=row.text)


class SavedTextWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(max_length=saved_texts.MAX_NAME, pattern=saved_texts.NAME_PATTERN)
    html: str = Field(max_length=saved_texts.MAX_HTML)


@mail_router.get("/saved-texts")
def list_saved_texts(db: DbSession, user: CurrentUser) -> list[SavedTextOut]:
    """The user's saved texts, by name."""
    return [SavedTextOut.of(row) for row in saved_texts.saved_texts_of(db, user.id)]


@mail_router.post("/saved-texts", status_code=201)
def add_saved_text(request: SavedTextWrite, db: DbSession, user: CurrentUser) -> SavedTextOut:
    """One more, sanitised. ``saved_text_name_taken`` and ``too_many`` (409),
    ``saved_text_empty`` (400)."""
    return SavedTextOut.of(saved_texts.add(db, user.id, name=request.name, html=request.html))


@mail_router.put("/saved-texts/{saved_text_id}")
def change_saved_text(
    saved_text_id: SavedTextId, request: SavedTextWrite, db: DbSession, user: CurrentUser
) -> SavedTextOut:
    """The saved text changed, sanitised. ``saved_text_not_found`` (404), else as adding one."""
    changed = saved_texts.change(db, user.id, saved_text_id, name=request.name, html=request.html)
    return SavedTextOut.of(changed)


@mail_router.delete("/saved-texts/{saved_text_id}", status_code=204)
def remove_saved_text(saved_text_id: SavedTextId, db: DbSession, user: CurrentUser) -> None:
    saved_texts.remove(db, user.id, saved_text_id)
