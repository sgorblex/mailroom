"""Quick views (``docs/requirements/mail-client.md``, *Quick views*): listing the user's, creating,
changing, ordering and deleting them, choosing a list's default, and how many of a list's messages
one leaves out. The lists read with one when asked (``quick_view`` on a folder's or a view's
messages, a search, a count and a bulk action)."""

from __future__ import annotations

from typing import Annotated, Literal, Self

from fastapi import Path, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from mailroom.api.deps import AccountId, Context, CurrentUser, DbSession
from mailroom.api.routes.mail._shared import mail_router
from mailroom.api.routes.mail.folders import FolderPath
from mailroom.api.routes.mail.read import Group, ListOrder
from mailroom.api.routes.mail.views import ViewId
from mailroom.auth.users import BuiltInView
from mailroom.database import release_connection
from mailroom.mail import filter_lines, quick_views, saved_views, service
from mailroom.mail.quick_views import DefaultHere, Place, RowPart, Shown
from mailroom.models import SavedView
from mailroom_core.config import MAX_SAFE_INTEGER
from mailroom_core.mail import SearchQuery

QuickViewId = Annotated[int, Path(ge=1, le=MAX_SAFE_INTEGER)]
QuickViewName = Annotated[str, Field(min_length=1, max_length=quick_views.MAX_NAME)]
FilterLine = Annotated[str, Field(max_length=service.MAX_LINE)]


class PlaceModel(BaseModel):
    """A list: a folder (``account_id``, ``folder``) or a ``view``."""

    model_config = ConfigDict(extra="forbid")

    account_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | None = None
    folder: FolderPath | None = None
    view: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | BuiltInView | None = None
    """A saved view's id, or a built-in one."""

    @model_validator(mode="after")
    def _one(self) -> Self:
        if (self.account_id is None) != (self.folder is None) or (self.folder is None) == (
            self.view is None
        ):
            msg = "Give an account and a folder, or a view."
            raise ValueError(msg)
        return self

    @classmethod
    def of(cls, place: Place) -> PlaceModel:
        return cls(account_id=place.account, folder=place.folder, view=place.view)

    def place(self) -> Place:
        return Place(self.account_id, self.folder, self.view)


class QuickViewOut(BaseModel):
    id: int
    name: str
    query: str | None
    """A line of the search syntax, criteria only; null to keep all."""
    order: ListOrder
    hidden: list[RowPart]
    """The parts its rows leave out."""
    places: list[PlaceModel] | None
    """The lists it is offered above; null: every one."""
    default_in: list[PlaceModel]
    """The lists that open with it."""

    @classmethod
    def of(cls, shown: Shown) -> QuickViewOut:
        row = shown.quick_view
        return cls.model_validate(
            {
                "id": row.id,
                "name": row.name,
                "query": row.query,
                "order": "oldest" if row.oldest_first else "newest",
                "hidden": row.hidden,
                "places": None
                if shown.places is None
                else [PlaceModel.of(place) for place in shown.places],
                "default_in": [PlaceModel.of(place) for place in shown.default_in],
            }
        )


class QuickViews(BaseModel):
    quick_views: list[QuickViewOut]

    @classmethod
    def of(cls, shown: list[Shown]) -> QuickViews:
        return cls(quick_views=[QuickViewOut.of(each) for each in shown])


class DefaultHereModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    place: PlaceModel
    on: bool = True

    def chosen(self) -> DefaultHere:
        return DefaultHere(self.place.place(), self.on)


Places = Annotated[list[PlaceModel], Field(min_length=1, max_length=quick_views.MAX_PLACES)]


class QuickViewCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: QuickViewName
    query: FilterLine | None = None
    order: ListOrder = "newest"
    hidden: set[RowPart] = Field(default_factory=set)
    places: Places | None = None
    """Null or absent: offered above every list."""
    default_here: DefaultHereModel | None = None


class QuickViewChange(BaseModel):
    """What is given replaces the quick view's: ``query`` null or blank is no filter, ``places``
    null every list."""

    model_config = ConfigDict(extra="forbid")

    name: QuickViewName | None = None
    query: FilterLine | None = None
    order: ListOrder | None = None
    hidden: set[RowPart] | None = None
    places: Places | None = None
    default_here: DefaultHereModel | None = None


class QuickViewOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    quick_view_ids: list[int] = Field(max_length=quick_views.MAX_QUICK_VIEWS)
    """Every one of the user's quick views, each once, in the new order."""


class DefaultSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    place: PlaceModel
    quick_view_id: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)] | None
    """Null: the list opens whole."""


class LeftOut(BaseModel):
    left_out: int
    """The messages of the list the quick view's filter leaves out (conversations with
    ``group=thread``, where the list reads the index); 0 without a filter."""


@mail_router.get("/quick-views")
def list_quick_views(db: DbSession, user: CurrentUser) -> QuickViews:
    """The user's quick views, in their order; *All* is built in and not listed."""
    return QuickViews.of(quick_views.quick_views_of(db, user.id))


@mail_router.post("/quick-views", status_code=201)
def create_quick_view(
    request: QuickViewCreate, ctx: Context, db: DbSession, user: CurrentUser
) -> QuickViewOut:
    shown = quick_views.create(
        db,
        user.id,
        service.account_ids(ctx, user.id),
        request.name,
        query=request.query,
        oldest_first=request.order == "oldest",
        hidden=request.hidden,
        places=None if request.places is None else [each.place() for each in request.places],
        default_here=None if request.default_here is None else request.default_here.chosen(),
    )
    return QuickViewOut.of(shown)


@mail_router.put("/quick-views/order")
def reorder_quick_views(request: QuickViewOrder, db: DbSession, user: CurrentUser) -> QuickViews:
    return QuickViews.of(quick_views.reorder(db, user.id, request.quick_view_ids))


@mail_router.put("/quick-views/default")
def set_default_quick_view(
    request: DefaultSet, ctx: Context, db: DbSession, user: CurrentUser
) -> QuickViews:
    """Makes a quick view the one a list opens with, offered there too; or none."""
    accounts = service.account_ids(ctx, user.id)
    place = request.place.place()
    return QuickViews.of(
        quick_views.set_default(db, user.id, accounts, place, request.quick_view_id)
    )


@mail_router.patch("/quick-views/{quick_view_id}")
def change_quick_view(
    quick_view_id: QuickViewId,
    request: QuickViewChange,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
) -> QuickViewOut:
    given = request.model_fields_set
    change = quick_views.Change(
        name=request.name,
        query=(request.query or "") if "query" in given else None,
        oldest_first=None if request.order is None else request.order == "oldest",
        hidden=request.hidden,
        everywhere="places" in given and request.places is None,
        places=None if request.places is None else [each.place() for each in request.places],
        default_here=None if request.default_here is None else request.default_here.chosen(),
    )
    accounts = service.account_ids(ctx, user.id)
    return QuickViewOut.of(quick_views.change(db, user.id, accounts, quick_view_id, change))


@mail_router.delete("/quick-views/{quick_view_id}", status_code=204)
def delete_quick_view(quick_view_id: QuickViewId, db: DbSession, user: CurrentUser) -> None:
    quick_views.remove(db, user.id, quick_view_id)


@mail_router.get("/accounts/{account_id}/quick-views/{quick_view_id}/left-out")
def folder_left_out(
    account_id: AccountId,
    quick_view_id: QuickViewId,
    folder: Annotated[str, Query(min_length=1, max_length=service.MAX_FOLDER)],
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    subfolders: bool = False,
    group: Group = None,
) -> LeftOut:
    """How many of the folder's messages the quick view leaves out: from the index where it holds
    the folder (by conversation with ``group``), else counted on the mail server."""
    line = quick_views.owned(db, user.id, quick_view_id).query
    if line is None:
        return LeftOut(left_out=0)
    release_connection(db)
    left_out = service.hidden_in_folder(
        ctx,
        user.id,
        account_id,
        folder,
        filter_lines.applied(SearchQuery(), line),
        subfolders=subfolders,
        group=group == "thread",
        via=ctx.origin.via,
    )
    return LeftOut(left_out=left_out)


@mail_router.get("/views/{view_id}/quick-views/{quick_view_id}/left-out")
def view_left_out(
    view_id: ViewId | Literal["all_inboxes"],
    quick_view_id: QuickViewId,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    subfolders: bool = False,
    group: Group = None,
) -> LeftOut:
    """How many of the messages of a saved view or *All inboxes* the quick view leaves out, from
    the index, as the view reads them. The views by role, read live in part, are not counted."""
    view = saved_views.shown_view(db, user.id, view_id, subfolders=subfolders)
    line = quick_views.owned(db, user.id, quick_view_id).query
    if line is None:
        return LeftOut(left_out=0)
    sources, query = saved_views.reading(
        ctx, db, user.id, view, subfolders=subfolders, via=ctx.origin.via
    )
    left_out = service.hidden_in_view(
        ctx,
        user.id,
        sources,
        query,
        filter_lines.applied(query or SearchQuery(), line),
        subfolders=isinstance(view, SavedView) and view.subfolders,
        group=group == "thread",
        via=ctx.origin.via,
    )
    return LeftOut(left_out=left_out)
