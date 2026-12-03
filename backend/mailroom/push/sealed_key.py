"""The VAPID private key sealed at rest, as mailroom-core seals mailbox secrets
(``mailroom_core.crypto``) but under a key of its own: HKDF of ``MAILROOM_SECRETS_KEY`` with
another ``info``, so neither subkey opens the other's blobs.

AES-256-GCM, as ``format ‖ nonce ‖ ciphertext ‖ tag``. The associated data binds the blob to the
public key it belongs with: a private key stored beside another public key does not open."""

from __future__ import annotations

from secrets import token_bytes
from typing import NewType

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

PushSubkey = NewType("PushSubkey", bytes)
"""The key that seals the VAPID private key. Only ``push_subkey`` makes one."""

_FORMAT = 1
_NONCE_BYTES = 12
_TAG_BYTES = 16


class SealedKeyError(ValueError):
    """A blob that does not open: another secrets key, altered, or beside another public key."""


def push_subkey(secrets_key: bytes) -> PushSubkey:
    """Derive the sealing key from ``MAILROOM_SECRETS_KEY`` (its 32 bytes) for this one use."""
    hkdf = HKDF(algorithm=SHA256(), length=32, salt=None, info=b"mailroom push key")
    return PushSubkey(hkdf.derive(secrets_key))


def seal_private_key(subkey: PushSubkey, public_key: bytes, private_key: bytes) -> bytes:
    nonce = token_bytes(_NONCE_BYTES)
    sealed = AESGCM(subkey).encrypt(nonce, private_key, _associated_data(public_key))
    return bytes([_FORMAT]) + nonce + sealed


def open_private_key(subkey: PushSubkey, public_key: bytes, blob: bytes) -> bytes:
    """Raise ``SealedKeyError`` (without the value) unless the blob opens beside ``public_key``."""
    if len(blob) < 1 + _NONCE_BYTES + _TAG_BYTES or blob[0] != _FORMAT:
        raise SealedKeyError("not a sealed key of a known format")
    nonce = blob[1 : 1 + _NONCE_BYTES]
    try:
        return AESGCM(subkey).decrypt(nonce, blob[1 + _NONCE_BYTES :], _associated_data(public_key))
    except InvalidTag:
        raise SealedKeyError("sealed key does not open") from None


def _associated_data(public_key: bytes) -> bytes:
    return b"mailroom/v1/push-key/" + public_key
