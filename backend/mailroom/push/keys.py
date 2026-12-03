"""The instance's VAPID key pair (RFC 8292): made the first time it is asked for, by the API or the
worker, and kept in ``app.push_key``'s one row, its private part sealed (``sealed_key``). Two
processes asking at once make one: each inserts only if there is none, then both read the row.

Without ``MAILROOM_SECRETS_KEY`` there is nothing to seal it with: push is off, and says so. A key
that no longer opens (the secrets key changed since it was made) is replaced at once, and with it
go every device's subscription, made for the old public key: the browsers subscribe again from
the web. Two processes finding it so replace it once: the row is locked, then opened again."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from mailroom.accounts.secrets_key import secrets_key_from_env
from mailroom.errors import SECRETS_KEY_MISSING, Refusal
from mailroom.models import PushKey, PushSubscription
from mailroom.push.sealed_key import (
    PushSubkey,
    SealedKeyError,
    open_private_key,
    push_subkey,
    seal_private_key,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class VapidKey:
    public_key: bytes
    """The uncompressed P-256 point, as browsers take ``applicationServerKey``."""
    private_key: ec.EllipticCurvePrivateKey


def push_subkey_from_env() -> PushSubkey | None:
    """The key the VAPID private key is sealed under, or None without a usable
    ``MAILROOM_SECRETS_KEY`` (``secrets_subkey_from_env`` warns about that)."""
    key = secrets_key_from_env()
    return None if key is None else push_subkey(key)


def vapid_key(db: Session, subkey: PushSubkey | None) -> VapidKey:
    """The instance's key pair, made now if there is none, replaced if it does not open
    (``replace_unusable_key``); either commits. Refuses ``unavailable`` ``secrets_key_missing``
    without the secrets key."""
    if subkey is None:
        msg = "Push notifications need the instance's secrets key, which is not set."
        raise Refusal("unavailable", SECRETS_KEY_MISSING, msg)
    stored = _stored(db) or _create(db, subkey)
    opened = _opened(subkey, stored)
    if opened is None:
        return replace_unusable_key(db, subkey)
    return opened


def replace_unusable_key(db: Session, subkey: PushSubkey) -> VapidKey:
    """With the row locked: the stored key if it opens now (another process replaced it), else a
    new one in its place, every subscription deleted with it, which only the old public key's
    holder could push to; commits, with a warning that counts them."""
    stored = db.scalar(select(PushKey).with_for_update().execution_options(populate_existing=True))
    if stored is None:  # pragma: no cover -- the row is never deleted
        return vapid_key(db, subkey)
    opened = _opened(subkey, stored)
    if opened is not None:
        db.commit()
        return opened
    removed = int(getattr(db.execute(delete(PushSubscription)), "rowcount", 0) or 0)
    public, private = new_key_pair()
    stored.public_key = public
    stored.private_key_sealed = seal_private_key(subkey, public, private)
    stored.created_at = datetime.now(UTC)
    db.commit()
    logger.warning(
        "push_key_replaced",
        extra={"event": "push_key_replaced", "subscriptions_removed": removed},
    )
    return VapidKey(public, _private_key(private))


def _opened(subkey: PushSubkey, stored: PushKey) -> VapidKey | None:
    try:
        scalar = open_private_key(subkey, stored.public_key, stored.private_key_sealed)
    except SealedKeyError:
        return None
    return VapidKey(stored.public_key, _private_key(scalar))


def _private_key(scalar: bytes) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(scalar, "big"), ec.SECP256R1())


def new_key_pair() -> tuple[bytes, bytes]:
    """A fresh P-256 pair: the uncompressed public point and the 32-byte private scalar."""
    private = ec.generate_private_key(ec.SECP256R1())
    public = private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return public, private.private_numbers().private_value.to_bytes(32, "big")


def _stored(db: Session) -> PushKey | None:
    return db.scalar(select(PushKey).execution_options(populate_existing=True))


def _create(db: Session, subkey: PushSubkey) -> PushKey:
    public, private = new_key_pair()
    sealed = seal_private_key(subkey, public, private)
    made = db.scalar(
        insert(PushKey)
        .values(id=1, public_key=public, private_key_sealed=sealed)
        .on_conflict_do_nothing(index_elements=[PushKey.id])
        .returning(PushKey.id)
    )
    db.commit()
    if made is not None:
        logger.info("push_key_created", extra={"event": "push_key_created"})
    stored = _stored(db)
    if stored is None:  # pragma: no cover -- inserted or already there, and never deleted
        msg = "push key missing after its insert"
        raise RuntimeError(msg)
    return stored
