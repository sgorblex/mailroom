"""Each identity's signatures (``app.identity_signature``), written by the user in the web client's
rich editor and kept as sanitised HTML with their text, by name. A message Mailroom starts for the
user (a reply's or a forward's prefill, an agent's draft or send) carries the default one of the
identity it goes from, or another an agent names, in a marked block: in text below a ``-- ``
line, in HTML in a ``div`` with ``render.SIGNATURE_MARK``, which the web client finds again to
swap it when the From changes or the user picks another."""

from __future__ import annotations

import base64
import itertools
import logging
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from mailroom.errors import Refusal
from mailroom.models import IdentitySignature, User
from mailroom_core import mail as core
from mailroom_core import render

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from sqlalchemy import Select
    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom_core.config import AccountConfig

logger = logging.getLogger(__name__)

MAX_SIGNATURE_CHARS: Final = 20_000
"""Of a signature's HTML as written, its images aside."""
MAX_SIGNATURE_IMAGE_BYTES: Final = 100 * 1024
"""Of a signature's images together: a small logo, which every message signed with it carries."""
MAX_SIGNATURE_INPUT: Final = MAX_SIGNATURE_CHARS + MAX_SIGNATURE_IMAGE_BYTES * 3 // 2
"""Of its HTML with its images in it as base64, which makes them a third longer: enough for any
within the two limits, for the routes to refuse the rest before it is read."""
MAX_SIGNATURE_NAME: Final = 60
SIGNATURE_NAME_PATTERN: Final = r"^[^\x00-\x1f\x7f]+$"
MAX_SIGNATURES: Final = 20
"""Of an identity."""
TEXT_MARK: Final = "-- \n"
"""What a signature follows in text: the usual delimiter line."""
_DATA_URL: Final = re.compile(r"data:image/[a-z]+;base64,[a-z0-9+/=\s]*", re.IGNORECASE)
_KEPT_IMAGE: Final = re.compile(r'(?<= src=")data:image/[a-z]+;base64,[A-Za-z0-9+/=]*(?=")')
"""An image in a signature's HTML as kept."""


Choice = bool | str
"""Which signature a message carries: its identity's default one (True), none (False), or the
identity's of that name, whatever the case."""


@dataclass(frozen=True, slots=True)
class Signature:
    html: str
    """Its images as ``data:`` URLs, which a message's composing turns into inline parts."""
    text: str


@dataclass(frozen=True, slots=True)
class KeptSignature:
    id: int
    name: str
    signature: Signature
    default: bool
    """Messages from the identity start with it."""


def default_signatures(db: Session, user_id: int, account_id: int) -> dict[str, Signature]:
    """The default signature of each of the account's identities that has one, by lowercase
    address; the caller checked the account is the user's."""
    rows = db.scalars(_of_account(user_id, account_id).where(IdentitySignature.is_default))
    return {row.address: Signature(row.html, row.text) for row in rows}


def signatures_chosen(
    db: Session, user_id: int, account_id: int, choice: Choice
) -> dict[str, Signature]:
    """What ``choice`` gives each of the account's identities, by lowercase address, for
    ``chosen_for``; the caller checked the account is the user's."""
    if choice is False:
        return {}
    if choice is True:
        return default_signatures(db, user_id, account_id)
    name = choice.strip().lower()
    return {
        row.address: Signature(row.html, row.text)
        for row in db.scalars(_of_account(user_id, account_id))
        if row.name.lower() == name
    }


def chosen_for(chosen: Mapping[str, Signature], address: str, choice: Choice) -> Signature | None:
    """The signature of a message from ``address``, among ``signatures_chosen``;
    ``signature_not_found`` when ``choice`` names one the identity does not have, so that the
    message never goes out signed otherwise than asked."""
    signature = chosen.get(address.lower())
    if signature is None and isinstance(choice, str):
        msg = f"{address} has no signature of that name. Nothing was written or sent."
        raise Refusal("not_found", "signature_not_found", msg, coded=True)
    return signature


def kept_signatures(
    db: Session, user_id: int, account: AccountConfig
) -> list[tuple[str, list[KeptSignature]]]:
    """Each identity of the user's ``account``, in its order, by address with its signatures,
    oldest first."""
    kept: dict[str, list[KeptSignature]] = {}
    for row in db.scalars(_of_account(user_id, account.id).order_by(IdentitySignature.id)):
        kept.setdefault(row.address, []).append(_kept(row))
    return [(each.address, kept.get(each.address.lower(), [])) for each in account.identities]


def check_identity(account: AccountConfig, address: str) -> None:
    """Refuses an ``address`` that is none of the account's identities (``identity_not_found``)."""
    if all(identity.address.lower() != address.lower() for identity in account.identities):
        msg = "No such identity on this account."
        raise Refusal("not_found", "identity_not_found", msg, coded=True)


def add_signature(
    db: Session,
    user_id: int,
    account_id: int,
    address: str,
    *,
    name: str,
    html: str,
    default: bool,
    via: Via = "web",
) -> KeptSignature:
    """A new signature of the identity, sanitised; refused as ``change_signature`` refuses, and
    with ``too_many_signatures`` past ``MAX_SIGNATURES``. The caller checked the identity is the
    account's (``check_identity``) and the account the user's."""
    _lock(db, user_id)
    row = IdentitySignature(user_id=user_id, account_id=account_id, address=address.lower())
    others = _of_address(db, row)
    if len(others) >= MAX_SIGNATURES:
        msg = f"An address has at most {MAX_SIGNATURES} signatures."
        raise Refusal("conflict", "too_many_signatures", msg)
    _write(db, row, others, name=name, html=html, default=default)
    db.add(row)
    _commit(db)
    _log(user_id, account_id, "added", via)
    return _kept(row)


def change_signature(
    db: Session,
    user_id: int,
    account_id: int,
    signature_id: int,
    *,
    name: str | None = None,
    html: str | None = None,
    default: bool | None = None,
    via: Via = "web",
) -> KeptSignature:
    """The signature's name, HTML (sanitised) and whether it is its identity's default, in place
    of the one that was; what is None stays as it is. ``signature_not_found`` for none of the
    account's, ``signature_name_taken`` for a name another of the identity's has,
    ``signature_empty`` for one without text, ``signature_too_long`` past ``MAX_SIGNATURE_CHARS``
    and ``signature_images_too_large`` past ``MAX_SIGNATURE_IMAGE_BYTES``. ``html`` may name the
    images the signature has as ``images_named`` does, to keep them."""
    _lock(db, user_id)
    row = _row(db, user_id, account_id, signature_id)
    others = [each for each in _of_address(db, row) if each.id != row.id]
    _write(
        db,
        row,
        others,
        name=row.name if name is None else name,
        html=html,
        default=row.is_default if default is None else default,
    )
    _commit(db)
    _log(user_id, account_id, "changed", via)
    return _kept(row)


def remove_signature(db: Session, user_id: int, account_id: int, signature_id: int) -> None:
    """``signature_not_found`` for none of the account's. No other takes the place of a default:
    the identity's messages then start with none."""
    _lock(db, user_id)
    db.delete(_row(db, user_id, account_id, signature_id))
    db.commit()
    _log(user_id, account_id, "removed", "web")


def _of_account(user_id: int, account_id: int) -> Select[IdentitySignature]:
    return select(IdentitySignature).where(
        IdentitySignature.user_id == user_id, IdentitySignature.account_id == account_id
    )


def _lock(db: Session, user_id: int) -> None:
    """One change of the user's signatures at a time: the checks below read the others."""
    db.execute(select(User.id).where(User.id == user_id).with_for_update())


def _row(db: Session, user_id: int, account_id: int, signature_id: int) -> IdentitySignature:
    row = db.scalar(_of_account(user_id, account_id).where(IdentitySignature.id == signature_id))
    if row is None:
        raise Refusal("not_found", "signature_not_found", "No such signature.", coded=True)
    return row


def _kept(row: IdentitySignature) -> KeptSignature:
    return KeptSignature(row.id, row.name, Signature(row.html, row.text), row.is_default)


def _of_address(db: Session, row: IdentitySignature) -> Sequence[IdentitySignature]:
    """The signatures kept for the identity ``row`` is of."""
    return db.scalars(
        _of_account(row.user_id, row.account_id).where(IdentitySignature.address == row.address)
    ).all()


def _write(
    db: Session,
    row: IdentitySignature,
    others: Sequence[IdentitySignature],
    *,
    name: str,
    html: str | None,
    default: bool,
) -> None:
    """``html`` sanitised, None to keep the row's; ``others``: the rest of the identity's."""
    if html is None:
        cleaned, text = row.html, row.text
    else:
        cleaned = _sanitised(html, _KEPT_IMAGE.findall(row.html or ""))
        text = core.html_text(cleaned).strip()
    if not text:
        raise Refusal("invalid", "signature_empty", "The signature has no text.")
    if any(other.name.lower() == name.lower() for other in others):
        raise _name_taken()
    if default:
        for other in others:
            other.is_default = False
        # Before the new one: the index allows one default at a time.
        db.flush()
    row.name, row.html, row.text, row.is_default = name, cleaned, text, default


def _sanitised(html: str, images: Sequence[str]) -> str:
    """``html`` as a message's is, without marks, its raster ``data:`` images kept in it and those
    of ``images`` it names (``images_named``) put back."""
    if len(_DATA_URL.sub("", html)) > MAX_SIGNATURE_CHARS:
        msg = f"A signature is at most {MAX_SIGNATURE_CHARS} characters of HTML, its images aside."
        raise Refusal("invalid", "signature_too_long", msg)
    named = {f"image-{number}": url for number, url in enumerate(images, 1)}
    out = render.outgoing_html(html, content_ids=named, signature_mark=False)
    urls = named | {
        image.content_id: (
            f"data:{image.content_type};base64,{base64.b64encode(image.content).decode()}"
        )
        for image in out.images
    }
    size = 0

    def embedded(match: re.Match[str]) -> str:
        nonlocal size
        url = urls[match[1]]
        # Each time it shows, since each is kept: before the text with them all is made.
        size += (len(url) - url.index(",") - 1) * 3 // 4 - url[-2:].count("=")
        if size > MAX_SIGNATURE_IMAGE_BYTES:
            limit = render.format_size(MAX_SIGNATURE_IMAGE_BYTES)
            msg = f"A signature's images are at most {limit} together."
            raise Refusal("invalid", "signature_images_too_large", msg)
        return url

    shown = "|".join(re.escape(content_id) for content_id in out.content_ids)
    if not shown:
        return out.html.strip()
    return re.sub(rf'(?<= src=")cid:({shown})(?=")', embedded, out.html).strip()


def images_named(html: str) -> str:
    """A signature's HTML for an agent, whose context its images would fill: each named in turn,
    ``cid:image-1`` on, which ``change_signature`` takes for the image it stands for."""
    numbers = itertools.count(1)
    return _KEPT_IMAGE.sub(lambda _: f"cid:image-{next(numbers)}", html)


def _name_taken() -> Refusal:
    msg = "The address has a signature of this name."
    return Refusal("conflict", "signature_name_taken", msg)


def _log(user_id: int, account_id: int, outcome: str, via: Via) -> None:
    logger.info(
        "signature_changed",
        extra={
            "event": "signature_changed",
            "user_id": user_id,
            "account_id": account_id,
            "outcome": outcome,
            "via": via,
        },
    )


def _commit(db: Session) -> None:
    """The database may fold the case of two names that ``str.lower`` tells apart."""
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise _name_taken() from None


def text_block(signature: Signature) -> str:
    return f"{TEXT_MARK}{signature.text}"


def html_block(signature: Signature | None) -> str:
    """Empty without a signature: where the web client puts one if the From changes."""
    return f"<div {render.SIGNATURE_MARK}>{'' if signature is None else signature.html}</div>"


def signed_text(text: str, signature: Signature | None) -> str:
    """``text`` with the signature below it."""
    if signature is None:
        return text
    return f"{text}\n\n{text_block(signature)}" if text else text_block(signature)


def signed_html(html: str | None, signature: Signature | None) -> str | None:
    """``html`` with the signature below it; None without HTML."""
    if html is None or signature is None:
        return html
    return f"{html}{html_block(signature)}"
