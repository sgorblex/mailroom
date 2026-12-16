"""The image proxy's route (``mailroom.mail.image_proxy``): one remote image, by a token the HTML
view made. On a router of its own, outside the session check: the message's frame has an opaque
origin, so the browser sends the ``SameSite=Strict`` cookie with none of its requests, and the
token alone names the user and the URL."""

from __future__ import annotations

import logging
import time
from typing import TYPE_CHECKING, Annotated, Final

from fastapi import APIRouter, Path, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from mailroom.api.deps import DbSession
from mailroom.api.refusals import refused
from mailroom.database import release_connection
from mailroom.mail.image_proxy import (
    MAX_TOKEN_CHARS,
    ImageError,
    fetch_image,
    opened_token,
)
from mailroom.models import User

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.mail.image_proxy import ImageKey

logger = logging.getLogger(__name__)

image_router = APIRouter(prefix="/mail")

IMAGE_CACHE: Final = "private, max-age=86400"
IMAGE_HEADERS: Final = {
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": IMAGE_CACHE,
}
_NOT_FOUND: Final = "No such image."


def _user_exists(db: Session, user_id: int) -> bool:
    """Whether the user is still there; the connection goes back to the pool at once, not held
    through the fetch's seconds."""
    try:
        return db.get(User, user_id) is not None
    finally:
        release_connection(db)


@image_router.get("/images/{token}", response_class=Response)
async def proxied_image(
    token: Annotated[str, Path(min_length=3, max_length=MAX_TOKEN_CHARS)],
    request: Request,
    db: DbSession,
) -> Response:
    """The image the token names, fetched now (``fetch_image``), with headers of Mailroom's own
    alone; 404 for a token that does not open or whose user is gone, 502 with the reason when the
    image cannot be served. Nothing is kept."""
    key: ImageKey | None = request.app.state.image_key
    opened = None if key is None else opened_token(key, token, time.time())
    if opened is None:
        raise refused(404, "not_found", _NOT_FOUND)
    user_id, url = opened
    if not await run_in_threadpool(_user_exists, db, user_id):
        raise refused(404, "not_found", _NOT_FOUND)
    try:
        image = await fetch_image(url)
    except ImageError as exc:
        logger.info(
            "mail_image_failed",
            extra={"event": "mail_image_failed", "user_id": user_id, "code": exc.code},
        )
        raise refused(502, exc.code, str(exc)) from exc
    return Response(content=image.content, media_type=image.content_type, headers=IMAGE_HEADERS)
