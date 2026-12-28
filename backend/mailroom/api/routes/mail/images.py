"""The image proxy's route (``mailroom.mail.image_proxy``): one remote image, by a token the HTML
view made. On a router of its own, outside the session check: the message's frame has an opaque
origin, so the browser sends the ``SameSite=Strict`` cookie with none of its requests, and the
token alone names the user and the URL."""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Final

from fastapi import APIRouter, Path, Request
from fastapi.responses import Response
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from mailroom.api.deps import DbSession
from mailroom.api.refusals import refused
from mailroom.database import release_connection
from mailroom.mail.arrival_images import copy_of, keep
from mailroom.mail.image_proxy import (
    MAX_TOKEN_CHARS,
    ImageError,
    fetch_image,
    opened_token,
)
from mailroom.models import User

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.mail.arrival_images import Copy
    from mailroom.mail.image_proxy import ImageKey, ProxiedImage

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


def _looked_up(db: Session, user_id: int, url: str) -> tuple[bool, Copy | None]:
    """Whether the user is still there, and what is known of the image from its mail's arrival;
    the connection goes back to the pool at once, not held through a fetch's seconds."""
    try:
        return db.get(User, user_id) is not None, copy_of(db, user_id, url)
    finally:
        release_connection(db)


def _keep(db: Session, user_id: int, url: str, outcome: ProxiedImage | ImageError) -> None:
    """Keep what the fetch gave; without the database, the image is answered all the same."""
    try:
        keep(db, user_id, url, outcome, datetime.now(UTC))
        db.commit()
    except SQLAlchemyError as exc:
        logger.warning(
            "mail_image_not_kept",
            extra={
                "event": "mail_image_not_kept",
                "user_id": user_id,
                "error_type": type(exc).__name__,
            },
        )
    finally:
        release_connection(db)


async def _image(
    db: Session, user_id: int, url: str, copy: Copy | None, *, held: bool
) -> ProxiedImage:
    """The copy fetched as the mail arrived, or why there is none, without asking the image's
    server; else the image fetched now, and kept if its message's images are being fetched.
    ``held``: never fetched now, also when the copy went since its document was made."""
    if copy is not None and copy.image is not None:
        return copy.image
    if copy is not None and copy.problem is not None:
        raise ImageError(copy.problem)
    if held:
        raise ImageError("image_unavailable")
    try:
        image = await fetch_image(url)
    except ImageError as exc:
        if copy is not None:
            await run_in_threadpool(_keep, db, user_id, url, exc)
        raise
    if copy is not None:
        await run_in_threadpool(_keep, db, user_id, url, image)
    return image


@image_router.get("/images/{token}", response_class=Response)
async def proxied_image(
    token: Annotated[str, Path(min_length=3, max_length=MAX_TOKEN_CHARS)],
    request: Request,
    db: DbSession,
) -> Response:
    """The image the token names, as fetched when its mail arrived or else now (``_image``), with
    headers of Mailroom's own alone; 404 for a token that does not open or whose user is gone, 502
    with the reason when the image cannot be served."""
    key: ImageKey | None = request.app.state.image_key
    opened = None if key is None else opened_token(key, token, time.time())
    if opened is None:
        raise refused(404, "not_found", _NOT_FOUND)
    user_id, url, held = opened
    exists, copy = await run_in_threadpool(_looked_up, db, user_id, url)
    if not exists:
        raise refused(404, "not_found", _NOT_FOUND)
    try:
        image = await _image(db, user_id, url, copy, held=held)
    except ImageError as exc:
        logger.info(
            "mail_image_failed",
            extra={"event": "mail_image_failed", "user_id": user_id, "code": exc.code},
        )
        raise refused(502, exc.code, str(exc)) from exc
    return Response(content=image.content, media_type=image.content_type, headers=IMAGE_HEADERS)
