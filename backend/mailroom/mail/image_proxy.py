"""The image proxy: a remote image of a message whose remote content the user shows, fetched by the
app (never mailroom-core) through ``safe_fetch``, so that the image's server sees the instance,
never the reader, unless that user turned it off (``User.image_proxy``). It is never an open proxy:
it fetches only a URL sealed in a token the HTML view made for that user (``image_token``), and
keeps only the images of mail fetched as it arrived (``mailroom.mail.arrival_images``).

A token is the user's id in clear (nginx limits each user's requests by it), a dot, then the URL
and its expiry sealed with AES-256-GCM, base64url, under a subkey of ``MAILROOM_SECRETS_KEY`` of
its own, the user's id bound in as associated data. Sealed rather than only signed: nginx and the
API log request paths, and a URL from mail must reach no log. The nonce is an HMAC of what is
sealed, under a second subkey, and the expiry the end of the hour ``TOKEN_HOURS`` on, so that one
image keeps one URL for an hour and the browser's cache answers it again; a nonce repeats only
with what it seals. A token can be ``held``: its image is answered from its copy alone, never
fetched, for images shown without the user asking (``arrival_images.shown_unasked``)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal, NamedTuple

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from mailroom.accounts.secrets_key import secrets_key_from_env
from mailroom.net.safe_fetch import FetchError, safe_fetch
from mailroom_core import mail as core
from mailroom_core.mail import DISPLAYED_IMAGES

if TYPE_CHECKING:
    from mailroom.net.safe_fetch import FetchProblem
    from mailroom_core.render import RemoteImage

PROXY_PATH: Final = "/api/v1/mail/images/"
"""Where a token is served, on the instance's own origin."""
MAX_IMAGE_BYTES: Final = 5 * 1024 * 1024
CONNECT_SECONDS: Final = 5.0
FETCH_SECONDS: Final = 10.0
"""For the whole fetch, redirects included."""
MAX_REDIRECTS: Final = 3
MAX_URL_BYTES: Final = 2048
"""A longer image source is not proxied: the HTML view removes it."""
TOKEN_HOURS: Final = 24
MAX_TOKEN_CHARS: Final = 20 + 4 * ((12 + 8 + 1 + MAX_URL_BYTES + 16 + 2) // 3)
"""The longest token ``image_token`` makes: an id, a dot, the nonce, expiry, held mark, URL
and tag."""
USER_AGENT: Final = "Mozilla/5.0 (compatible; Mailroom image proxy)"
RASTER_IMAGES: Final = DISPLAYED_IMAGES | {"image/avif"}
_ACCEPT: Final = "image/avif,image/webp,image/png,image/jpeg,image/gif"
_NONCE_BYTES: Final = 12
_EXPIRY_BYTES: Final = 8
_TAG_BYTES: Final = 16
_HELD: Final = b"\0"
"""Before the URL a held token seals: no URL starts with it."""
_USER_ID: Final = re.compile(r"[1-9][0-9]{0,17}")
_SEALED: Final = re.compile(r"[A-Za-z0-9_-]+")
_AVIF_BRANDS: Final = frozenset({b"avif", b"avis"})

ImageProblem = Literal["image_refused", "image_unavailable", "image_too_large", "image_not_raster"]
_PROBLEMS: Final[dict[FetchProblem, ImageProblem]] = {
    "url": "image_refused",
    "address": "image_refused",
    "redirect": "image_refused",
    "unresolved": "image_unavailable",
    "timeout": "image_unavailable",
    "failed": "image_unavailable",
    "too_large": "image_too_large",
}
MESSAGES: Final[dict[ImageProblem, str]] = {
    "image_refused": "This image's address may not be fetched.",
    "image_unavailable": "This image could not be fetched.",
    "image_too_large": f"This image is over {MAX_IMAGE_BYTES // (1024 * 1024)} MiB.",
    "image_not_raster": "This is not a PNG, JPEG, GIF, WebP or AVIF image.",
}


@dataclass(frozen=True, slots=True)
class ImageKey:
    """The subkeys tokens are sealed under; only ``image_key`` makes one."""

    seal: bytes
    nonce: bytes


def image_key(secrets_key: bytes) -> ImageKey:
    """Derive the image proxy's subkeys from ``MAILROOM_SECRETS_KEY`` (its 32 bytes): HKDF with
    ``info`` of their own, so no other subkey opens or makes a token."""

    def derived(info: bytes) -> bytes:
        return HKDF(algorithm=SHA256(), length=32, salt=None, info=info).derive(secrets_key)

    return ImageKey(derived(b"mailroom image proxy seal"), derived(b"mailroom image proxy nonce"))


def image_key_from_env() -> ImageKey | None:
    """The image proxy's key, or None without a usable ``MAILROOM_SECRETS_KEY`` (no mail can be
    read then, so no token is wanted; ``secrets_subkey_from_env`` warns about it)."""
    key = secrets_key_from_env()
    return None if key is None else image_key(key)


def _associated_data(user_id: int) -> bytes:
    return f"mailroom/v1/image/{user_id}".encode("ascii")


def fits_token(url: str) -> bool:
    """Whether ``url`` is short enough to be proxied (``MAX_URL_BYTES``)."""
    return len(url.encode()) <= MAX_URL_BYTES


def image_token(
    key: ImageKey, user_id: int, url: str, now: float, *, held: bool = False
) -> str | None:
    """The token for ``url`` (an ``http(s)`` image source the HTML view keeps) for ``user_id``,
    valid until the end of the hour ``TOKEN_HOURS`` after ``now`` (seconds since the epoch); None
    for a URL over ``MAX_URL_BYTES``. ``held``: it never has the image fetched."""
    if not fits_token(url):
        return None
    expires = (int(now) // 3600 + TOKEN_HOURS + 1) * 3600
    sealed_text = expires.to_bytes(_EXPIRY_BYTES, "big") + (_HELD if held else b"") + url.encode()
    associated = _associated_data(user_id)
    # No NUL in the associated data: the HMAC's input splits one way only.
    nonce = hmac.digest(key.nonce, associated + b"\0" + sealed_text, hashlib.sha256)
    nonce = nonce[:_NONCE_BYTES]
    sealed = AESGCM(key.seal).encrypt(nonce, sealed_text, associated)
    return f"{user_id}.{base64.urlsafe_b64encode(nonce + sealed).rstrip(b'=').decode('ascii')}"


def proxied_images(
    key: ImageKey | None, user_id: int, now: float, *, held: bool = False
) -> RemoteImage:
    """What the HTML view serves for each remote image source the user shows: its proxy URL, a
    path on the instance's origin, or None (removed) for a URL over ``MAX_URL_BYTES`` or without
    a key. ``held`` as for ``image_token``."""

    def proxied(url: str) -> str | None:
        token = None if key is None else image_token(key, user_id, url, now, held=held)
        return None if token is None else f"{PROXY_PATH}{token}"

    return proxied


class OpenedToken(NamedTuple):
    user_id: int
    url: str
    held: bool
    """The image is answered from its copy alone, never fetched."""


def opened_token(key: ImageKey, token: str, now: float) -> OpenedToken | None:
    """What ``token`` names, or None when it is malformed, not sealed under ``key``
    for that user, or expired at ``now``."""
    user, _dot, sealed_text = token.partition(".")
    if _USER_ID.fullmatch(user) is None or _SEALED.fullmatch(sealed_text) is None:
        return None
    try:
        sealed = base64.urlsafe_b64decode(sealed_text + "=" * (-len(sealed_text) % 4))
    except ValueError:  # binascii.Error, for a length no base64 has
        return None
    if len(sealed) < _NONCE_BYTES + _EXPIRY_BYTES + _TAG_BYTES:
        return None
    user_id = int(user)
    try:
        opened = AESGCM(key.seal).decrypt(
            sealed[:_NONCE_BYTES], sealed[_NONCE_BYTES:], _associated_data(user_id)
        )
    except InvalidTag:
        return None
    if int.from_bytes(opened[:_EXPIRY_BYTES], "big") <= now:
        return None
    source = opened[_EXPIRY_BYTES:]
    held = source.startswith(_HELD)
    try:
        return OpenedToken(user_id, source.removeprefix(_HELD).decode(), held)
    except UnicodeDecodeError:
        return None


def raster_type(data: bytes) -> str | None:
    """The raster image type ``data``'s bytes show (``RASTER_IMAGES``), else None, whatever was
    declared: SVG, HTML and the rest are no image the proxy serves."""
    kind = core.content_type(data, "application/octet-stream")
    if kind in DISPLAYED_IMAGES:
        return kind
    # ISO BMFF: a ``ftyp`` box first, its major brand, a minor version, then compatible brands.
    if len(data) >= 16 and data[4:8] == b"ftyp":
        size = min(int.from_bytes(data[:4], "big"), len(data), 256)
        brands = [data[8:12], *(data[i : i + 4] for i in range(16, size - 3, 4))]
        if _AVIF_BRANDS.intersection(brands):
            return "image/avif"
    return None


class ImageError(Exception):
    """The image cannot be served; ``code`` says why (``MESSAGES``), and ``read`` how many bytes
    its server had sent by then."""

    def __init__(self, code: ImageProblem, read: int = 0) -> None:
        super().__init__(MESSAGES[code])
        self.code: ImageProblem = code
        self.read = read


@dataclass(frozen=True, slots=True)
class ProxiedImage:
    content_type: str
    """One of ``RASTER_IMAGES``, from the bytes."""
    content: bytes


async def fetch_image(url: str) -> ProxiedImage:
    """The image at ``url``, fetched through ``safe_fetch`` within the proxy's limits, or
    ``ImageError``. Only a 200 that is a raster image is one."""
    read = 0

    def noted(size: int) -> None:
        nonlocal read
        read += size

    try:
        fetched = await safe_fetch(
            url,
            max_bytes=MAX_IMAGE_BYTES,
            max_redirects=MAX_REDIRECTS,
            headers={"Accept": _ACCEPT, "User-Agent": USER_AGENT},
            connect_timeout=CONNECT_SECONDS,
            read_timeout=FETCH_SECONDS,
            deadline=FETCH_SECONDS,
            allow_http=True,
            on_read=noted,
        )
    except FetchError as exc:
        raise ImageError(_PROBLEMS[exc.problem], read) from exc
    if fetched.status_code != 200:
        raise ImageError("image_unavailable", read)
    kind = raster_type(fetched.content)
    if kind is None:
        raise ImageError("image_not_raster", read)
    return ProxiedImage(kind, fetched.content)
