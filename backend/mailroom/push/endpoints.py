"""What a browser's subscription must be for Mailroom to keep it: an ``https://`` endpoint on the
default port at a known push service's host, which resolves to public addresses only, and the
browser's keys (RFC 8291) in their right form. The endpoint comes from the browser, so from the
user: without these checks the worker would POST wherever it said.

The known push services are the browser vendors' (``PUSH_SERVICE_HOSTS``);
``MAILROOM_PUSH_SERVICE_HOSTS`` adds hosts (comma or space separated; ``*.example.org`` for any
host below ``example.org``)."""

from __future__ import annotations

import base64
import binascii
import ipaddress
import logging
import os
import re
import socket
from dataclasses import dataclass
from functools import cache
from typing import TYPE_CHECKING, Final

import httpx
from cryptography.hazmat.primitives.asymmetric import ec

from mailroom.errors import Refusal
from mailroom.net.safe_fetch import is_public_address

if TYPE_CHECKING:
    from collections.abc import Callable

    from mailroom.net.safe_fetch import IpAddress

logger = logging.getLogger(__name__)

PUSH_SERVICE_HOSTS_ENV: Final = "MAILROOM_PUSH_SERVICE_HOSTS"
PUSH_SERVICE_HOSTS: Final = (
    "fcm.googleapis.com",
    "jmt17.google.com",
    "android.googleapis.com",
    "*.push.services.mozilla.com",
    "*.push.apple.com",
    "*.notify.windows.com",
)
"""Chrome and the other Chromium browsers (Firebase Cloud Messaging: ``fcm.googleapis.com``, and
``jmt17.google.com`` and the older ``android.googleapis.com`` that some Chrome builds hand out),
Firefox (autopush,
``updates.push.services.mozilla.com``), Safari (``web.push.apple.com``; Apple asks senders to
allow ``*.push.apple.com``) and Edge (Windows Push Notification Services, whose channels are
under ``notify.windows.com``, the subdomain changing)."""

MAX_ENDPOINT: Final = 2048
_LABEL = re.compile(r"(?!-)[a-z0-9-]{1,63}(?<!-)")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]*={0,2}")

type Resolve = Callable[[str], list[IpAddress]]


@dataclass(frozen=True, slots=True)
class BrowserKeys:
    p256dh: bytes
    auth: bytes


def resolve(host: str) -> list[IpAddress]:
    """Every address ``host`` resolves to, by the system's resolver."""
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    return [ipaddress.ip_address(str(info[4][0]).partition("%")[0]) for info in infos]


def checked_endpoint(endpoint: str, resolver: Resolve | None = None) -> str:
    """``endpoint``, exactly as the browser gave it, when it may be kept; else a refusal
    (``invalid``) naming why not: never the endpoint itself, which is a secret."""
    if not endpoint.isascii() or not endpoint.isprintable() or len(endpoint) > MAX_ENDPOINT:
        raise _refused("push_endpoint_invalid", "The push endpoint is not a URL.")
    try:
        url = httpx.URL(endpoint)
    except httpx.InvalidURL:
        raise _refused("push_endpoint_invalid", "The push endpoint is not a URL.") from None
    if url.scheme != "https" or url.port not in {None, 443} or url.userinfo or url.fragment:
        msg = "The push endpoint must be an https URL on the default port."
        raise _refused("push_endpoint_invalid", msg)
    host = url.host
    if not _is_host_name(host):
        raise _refused("push_endpoint_invalid", "The push endpoint's host is not a name.")
    if not is_push_service(host):
        # The host alone, never the endpoint: it tells which service to add, and is no secret.
        extra = {"event": "push_service_unknown", "push_host": host}
        logger.info("push_service_unknown", extra=extra)
        msg = "This browser's push service is not one this instance sends notifications to."
        raise _refused("push_service_unknown", msg)
    try:
        addresses = (resolver or resolve)(host)
    except OSError:
        addresses = []
    if not addresses or not all(is_public_address(address) for address in addresses):
        msg = "The push service's host does not resolve to public addresses."
        raise _refused("push_endpoint_private", msg)
    return endpoint


def is_push_service(host: str) -> bool:
    """Whether ``host`` (lower case) is a known push service's, or one the instance adds."""
    for entry in (*PUSH_SERVICE_HOSTS, *extra_push_service_hosts()):
        if entry.startswith("*."):
            if host.endswith(entry[1:]):
                return True
        elif host == entry:
            return True
    return False


def extra_push_service_hosts() -> tuple[str, ...]:
    """``MAILROOM_PUSH_SERVICE_HOSTS``'s entries; one that is not a host name, or ``*.`` and one
    of two labels or more, is left out with a warning."""
    return _listed_hosts(os.environ.get(PUSH_SERVICE_HOSTS_ENV, ""))


@cache
def _listed_hosts(raw: str) -> tuple[str, ...]:
    kept: list[str] = []
    for entry in raw.lower().replace(",", " ").split():
        name = entry.removeprefix("*.")
        if _is_host_name(name) and (name == entry or "." in name):
            kept.append(entry)
        else:
            logger.warning("%s: %r is not a host name, left out", PUSH_SERVICE_HOSTS_ENV, entry)
    return tuple(kept)


def _is_host_name(host: str) -> bool:
    labels = host.split(".")
    if len(host) > 253 or len(labels) < 2 or labels[-1].isdecimal():
        return False
    return all(_LABEL.fullmatch(label) for label in labels)


def browser_keys(p256dh: str, auth: str) -> BrowserKeys:
    """The browser's keys from their base64url text (padded or not): ``p256dh`` an uncompressed
    point on P-256, ``auth`` 16 bytes; else ``invalid`` ``push_keys_invalid``."""
    point, secret = _base64url(p256dh), _base64url(auth)
    if point is None or secret is None or len(point) != 65 or len(secret) != 16:
        raise _refused("push_keys_invalid", "The browser's push keys are not valid.")
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:
        raise _refused("push_keys_invalid", "The browser's push keys are not valid.") from None
    if point[0] != 0x04:
        raise _refused("push_keys_invalid", "The browser's push keys are not valid.")
    return BrowserKeys(point, secret)


def application_server_key(text: str) -> bytes:
    """The instance's public key as the browser says it subscribed with it (base64url, padded or
    not); else ``invalid`` ``push_keys_invalid``."""
    key = _base64url(text)
    if key is None or len(key) != 65:
        raise _refused("push_keys_invalid", "The browser's push keys are not valid.")
    return key


def _base64url(text: str) -> bytes | None:
    if _BASE64URL.fullmatch(text) is None:
        return None
    try:
        return base64.urlsafe_b64decode(text.rstrip("=") + "=" * (-len(text.rstrip("=")) % 4))
    except binascii.Error, ValueError:
        return None


def _refused(code: str, message: str) -> Refusal:
    return Refusal("invalid", code, message)
