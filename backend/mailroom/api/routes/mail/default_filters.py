"""Default filters (``docs/requirements/mail-client.md``, *Default filters*): listing the user's,
setting and clearing a folder's or a saved view's, and how many messages one hides. The lists
apply them when asked (``default_filter`` on a folder's or a view's messages, a search, a count
and a bulk action)."""

from __future__ import annotations

from typing import Annotated

from fastapi import Query
from pydantic import BaseModel, ConfigDict, Field

from mailroom.api.deps import AccountId, Context, CurrentUser, DbSession
from mailroom.api.routes.mail._shared import mail_router
from mailroom.api.routes.mail.folders import FolderPath
from mailroom.api.routes.mail.read import Group
from mailroom.api.routes.mail.views import ViewId
from mailroom.database import release_connection
from mailroom.mail import default_filters, filter_lines, saved_views, service
from mailroom.models import DefaultFilter
from mailroom_core.mail import SearchQuery

FilterLine = Annotated[str, Field(min_length=1, max_length=service.MAX_LINE)]
FolderQuery = Annotated[str, Query(min_length=1, max_length=service.MAX_FOLDER)]


class DefaultFilterOut(BaseModel):
    account_id: int | None
    folder: str | None
    """With ``account_id``, the folder's filter; else the view's (``view_id``)."""
    view_id: int | None
    query: str
    """A line of the search syntax: criteria only."""

    @classmethod
    def of(cls, row: DefaultFilter) -> DefaultFilterOut:
        return cls(
            account_id=row.account_id,
            folder=row.folder,
            view_id=row.saved_view_id,
            query=row.query,
        )


class DefaultFilters(BaseModel):
    filters: list[DefaultFilterOut]


class FolderFilterSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    folder: FolderPath
    query: FilterLine


class ViewFilterSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: FilterLine


class Hidden(BaseModel):
    hidden: int
    """The messages the default filter leaves out (conversations with ``group=thread``, where
    the list reads the index); 0 without a filter."""


@mail_router.get("/default-filters")
def list_default_filters(db: DbSession, user: CurrentUser) -> DefaultFilters:
    """The user's default filters, folders' first."""
    rows = default_filters.filters_of(db, user.id)
    return DefaultFilters(filters=[DefaultFilterOut.of(row) for row in rows])


@mail_router.put("/accounts/{account_id}/default-filter")
def set_folder_filter(
    account_id: AccountId, request: FolderFilterSet, ctx: Context, db: DbSession, user: CurrentUser
) -> DefaultFilterOut:
    """Sets the folder's default filter: a line of the search syntax, without ``in:``,
    ``account:`` or a message's text."""
    row = default_filters.set_folder_filter(
        db, user.id, service.account_ids(ctx, user.id), account_id, request.folder, request.query
    )
    return DefaultFilterOut.of(row)


@mail_router.delete("/accounts/{account_id}/default-filter", status_code=204)
def clear_folder_filter(
    account_id: AccountId, folder: FolderQuery, ctx: Context, db: DbSession, user: CurrentUser
) -> None:
    default_filters.clear_folder_filter(
        db, user.id, service.account_ids(ctx, user.id), account_id, folder
    )


@mail_router.get("/accounts/{account_id}/default-filter/hidden")
def folder_hidden(
    account_id: AccountId,
    folder: FolderQuery,
    ctx: Context,
    db: DbSession,
    user: CurrentUser,
    subfolders: bool = False,
    group: Group = None,
) -> Hidden:
    """How many of the folder's messages its default filter hides: from the index where it holds
    the folder (by conversation with ``group``), else counted on the mail server."""
    line = default_filters.folder_filter(db, user.id, account_id, folder)
    if line is None:
        return Hidden(hidden=0)
    release_connection(db)
    hidden = service.hidden_in_folder(
        ctx,
        user.id,
        account_id,
        folder,
        filter_lines.applied(SearchQuery(), line),
        subfolders=subfolders,
        group=group == "thread",
        via=ctx.origin.via,
    )
    return Hidden(hidden=hidden)


@mail_router.put("/views/{view_id}/default-filter")
def set_view_filter(
    view_id: ViewId, request: ViewFilterSet, db: DbSession, user: CurrentUser
) -> DefaultFilterOut:
    """Sets the saved view's default filter, as a folder's."""
    return DefaultFilterOut.of(default_filters.set_view_filter(db, user.id, view_id, request.query))


@mail_router.delete("/views/{view_id}/default-filter", status_code=204)
def clear_view_filter(view_id: ViewId, db: DbSession, user: CurrentUser) -> None:
    default_filters.clear_view_filter(db, user.id, view_id)


@mail_router.get("/views/{view_id}/default-filter/hidden")
def view_hidden(
    view_id: ViewId, ctx: Context, db: DbSession, user: CurrentUser, group: Group = None
) -> Hidden:
    """How many of the saved view's messages its default filter hides, from the index, as the
    view reads them."""
    view = saved_views.owned_view(db, user.id, view_id)
    line = default_filters.view_filter(db, user.id, view_id)
    if line is None:
        return Hidden(hidden=0)
    sources, query = saved_views.reading(ctx, db, user.id, view, via=ctx.origin.via)
    hidden = service.hidden_in_view(
        ctx,
        user.id,
        sources,
        query,
        filter_lines.applied(query or SearchQuery(), line),
        subfolders=view.subfolders,
        group=group == "thread",
        via=ctx.origin.via,
    )
    return Hidden(hidden=hidden)
