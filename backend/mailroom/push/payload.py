"""What a push message carries: a small JSON object the web's service worker shows as a
notification.

``{"kind", "title", "body", "tag", "url", "hidden", "data"}``: ``kind`` says what it is about
(``test``, ``new_mail``, ``new_mail_summary``, or ``clear``: the notifications whose tags
``data.tags`` names to close, ``mailroom.push.cleared``), ``tag`` lets a newer notification
replace an older one, ``url`` is the app's page a click opens (a path, never another site's),
and ``data`` is anything else the service worker needs. A device that hides content gets
``hidden`` true, an empty title and body and no ``data``: only the kind, tag and page, never a
sender or subject (``for_device``), but a ``clear``, whose tags are no more than its
notifications' own. The service worker words such a notification itself.

The encoded JSON is kept within ``MAX_PLAINTEXT`` (3993 octets, what a 4096-octet push message
holds after the encryption's header, delimiter and tag): the body is shortened first, then the
title, each ending with an ellipsis (``encoded``)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Final, Literal

from mailroom.push.encryption import MAX_PLAINTEXT

if TYPE_CHECKING:
    from collections.abc import Mapping

    from procrastinate.types import JSONDict, JSONValue

type PushKind = Literal["test", "new_mail", "new_mail_summary", "clear"]
MAX_TAG: Final = 64
MAX_URL: Final = 512
_ELLIPSIS: Final = "…"


def _is_path(url: str) -> bool:
    """A page of the app's own: a path, never another site's (``//host``)."""
    return url.startswith("/") and not url.startswith("//") and len(url) <= MAX_URL


@dataclass(frozen=True, slots=True)
class PushPayload:
    kind: PushKind
    title: str
    body: str = ""
    tag: str | None = None
    url: str | None = None
    data: Mapping[str, JSONValue] = field(default_factory=dict)
    hidden: bool = False

    def __post_init__(self) -> None:
        if self.tag is not None and len(self.tag) > MAX_TAG:
            msg = "a push payload's tag is too long"
            raise ValueError(msg)
        if self.url is not None and not _is_path(self.url):
            msg = "a push payload's url is not a path of the app's"
            raise ValueError(msg)

    def as_json(self) -> JSONDict:
        return {
            "kind": self.kind,
            "title": self.title,
            "body": self.body,
            "tag": self.tag,
            "url": self.url,
            "hidden": self.hidden,
            "data": dict(self.data),
        }


TEST_PAYLOAD: Final = PushPayload(
    kind="test", title="Mailroom", body="Notifications reach this device.", tag="test", url="/"
)
"""What a test push shows (the service worker may word it in the user's language)."""


def for_device(payload: PushPayload, *, hide_content: bool) -> PushPayload:
    """``payload`` as a device that hides content gets it: no title, body or data (but a
    ``clear``'s tags, which the device's notifications carry already)."""
    if not hide_content or payload.kind == "clear":
        return payload
    return replace(payload, title="", body="", data={}, hidden=True)


def encoded(payload: PushPayload, limit: int = MAX_PLAINTEXT) -> bytes:
    """``payload`` as compact UTF-8 JSON of at most ``limit`` octets, its ``data.preview``, then
    its body and then its title cut to fit. ``ValueError`` when the rest (tag, url, the other
    data) alone is too large."""
    for cut in ("preview", "body", "title"):
        raw = _dumped(payload)
        excess = len(raw) - limit
        if excess <= 0:
            return raw
        if cut == "preview":
            preview = payload.data.get("preview")
            if isinstance(preview, str):
                data = {**payload.data, "preview": _shortened(preview, excess)}
                payload = replace(payload, data=data)
        elif cut == "body":
            payload = replace(payload, body=_shortened(payload.body, excess))
        else:
            payload = replace(payload, title=_shortened(payload.title, excess))
    raw = _dumped(payload)
    if len(raw) > limit:
        msg = f"a push payload's tag, url and data take more than {limit} octets"
        raise ValueError(msg)
    return raw


def _dumped(payload: PushPayload) -> bytes:
    return json.dumps(payload.as_json(), ensure_ascii=False, separators=(",", ":")).encode()


def _shortened(text: str, excess: int) -> str:
    """``text`` at least ``excess`` octets shorter in JSON, ending with an ellipsis; empty when
    that leaves nothing. Characters are dropped whole, and JSON's escapes are counted."""
    if not text:
        return text
    needed = excess + len(_json_octets(_ELLIPSIS))
    kept = len(text)
    dropped = 0
    while kept > 0 and dropped < needed:
        kept -= 1
        dropped += len(_json_octets(text[kept]))
    return text[:kept].rstrip() + _ELLIPSIS if kept > 0 else ""


def _json_octets(text: str) -> bytes:
    return json.dumps(text, ensure_ascii=False)[1:-1].encode()
