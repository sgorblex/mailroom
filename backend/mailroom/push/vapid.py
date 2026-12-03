"""VAPID (RFC 8292): the instance names itself to a push service with a JWT signed by its key
(``mailroom.push.keys``), sent as ``Authorization: vapid t=<token>, k=<public key>``.

The token is ES256 (ECDSA on P-256 with SHA-256, the signature as ``r ‖ s``), its ``aud`` the push
service's origin, its ``exp`` ``TOKEN_HOURS`` ahead (at most 24 h, RFC 8292 Section 2), and its
``sub`` the instance's contact (``push_contact``), which some push services require: a ``mailto:``
or ``https:`` URI from ``MAILROOM_PUSH_CONTACT``, else the instance's own https origin
(``MAILROOM_PUBLIC_URL``), else none."""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import time
from functools import cache
from typing import TYPE_CHECKING, Final

import httpx
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.hashes import SHA256

from mailroom.config.public_url import public_url_from_env

if TYPE_CHECKING:
    from mailroom.push.keys import VapidKey

logger = logging.getLogger(__name__)

PUSH_CONTACT_ENV: Final = "MAILROOM_PUSH_CONTACT"
TOKEN_HOURS: Final = 12
_MAILTO: Final = re.compile(r"mailto:[^\s@<>]+@[^\s@<>]+")


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def audience(endpoint: str) -> str:
    """The origin of ``endpoint`` (an https URL on the default port, as kept)."""
    url = httpx.URL(endpoint)
    return f"https://{url.raw_host.decode('ascii')}"


def vapid_token(key: VapidKey, aud: str, *, sub: str | None, now: float | None = None) -> str:
    """A signed JWT for ``aud``, valid ``TOKEN_HOURS`` from ``now``."""
    issued = int(time.time() if now is None else now)
    header: dict[str, str | int] = {"typ": "JWT", "alg": "ES256"}
    claims: dict[str, str | int] = {"aud": aud, "exp": issued + TOKEN_HOURS * 3600}
    if sub is not None:
        claims["sub"] = sub
    signing_input = f"{_segment(header)}.{_segment(claims)}".encode("ascii")
    r, s = decode_dss_signature(key.private_key.sign(signing_input, ec.ECDSA(SHA256())))
    signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"{signing_input.decode('ascii')}.{b64url(signature)}"


def authorization(key: VapidKey, endpoint: str, *, sub: str | None) -> str:
    """The ``Authorization`` header for a push to ``endpoint``."""
    token = vapid_token(key, audience(endpoint), sub=sub)
    return f"vapid t={token}, k={b64url(key.public_key)}"


def _segment(value: dict[str, str | int]) -> str:
    return b64url(json.dumps(value, separators=(",", ":")).encode("utf-8"))


def push_contact() -> str | None:
    """The ``sub`` claim: ``MAILROOM_PUSH_CONTACT`` when it is a ``mailto:`` or ``https:`` URI
    (else, with a warning, as if unset), or the instance's https origin, or None."""
    return _contact(os.environ.get(PUSH_CONTACT_ENV, "").strip(), _public_origin())


def _public_origin() -> str | None:
    public = public_url_from_env()
    return public.origin if public is not None and public.origin.startswith("https://") else None


@cache
def _contact(raw: str, origin: str | None) -> str | None:
    if raw:
        if parsed_contact(raw) is not None:
            return raw
        logger.warning("%s is ignored: it must be a mailto: or https: URI.", PUSH_CONTACT_ENV)
    return origin


def parsed_contact(raw: str) -> str | None:
    """``raw`` when it is a ``mailto:`` address or an ``https:`` URL, printable ASCII."""
    if not raw.isascii() or not raw.isprintable() or len(raw) > 256:
        return None
    if _MAILTO.fullmatch(raw):
        return raw
    try:
        url = httpx.URL(raw)
    except httpx.InvalidURL:
        return None
    return raw if url.scheme == "https" and url.host else None
