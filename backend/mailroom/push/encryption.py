"""Web Push message encryption (RFC 8291) in the ``aes128gcm`` content coding (RFC 8188).

Each message gets a fresh P-256 key pair and a fresh 16-byte salt. ECDH of that key with the
browser's ``p256dh``, combined with its ``auth`` secret by HKDF, is the coding's input keying
material; the ephemeral public key is the header's ``keyid``. One record, as RFC 8291 requires,
of ``RECORD_SIZE`` octets: the plaintext, the ``0x02`` delimiter, no padding, and the 16-octet tag.
"""

from __future__ import annotations

import os
import struct
from typing import Final

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

RECORD_SIZE: Final = 4096
SALT_BYTES: Final = 16
TAG_BYTES: Final = 16
KEY_BYTES: Final = 65
"""An uncompressed P-256 point."""
HEADER_BYTES: Final = SALT_BYTES + 4 + 1 + KEY_BYTES
"""86: salt, ``rs``, ``idlen`` and the ephemeral public key as ``keyid``."""
MAX_MESSAGE: Final = 4096
"""What a push service must take at least (RFC 8030, Section 7.2)."""
MAX_PLAINTEXT: Final = MAX_MESSAGE - HEADER_BYTES - 1 - TAG_BYTES
"""3993 octets (RFC 8291, Section 4)."""
_DELIMITER: Final = b"\x02"


def _hkdf(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=SHA256(), length=length, salt=salt, info=info).derive(ikm)


def aes128gcm(
    plaintext: bytes, ikm: bytes, salt: bytes, keyid: bytes, record_size: int = RECORD_SIZE
) -> bytes:
    """``plaintext`` as one ``aes128gcm`` record with its header (RFC 8188, Section 2): the
    delimiter octet and no padding. ``ValueError`` when it does not fit in one record."""
    if len(salt) != SALT_BYTES or len(keyid) > 255:
        msg = "a 16-octet salt and a keyid of at most 255 octets"
        raise ValueError(msg)
    if len(plaintext) + len(_DELIMITER) + TAG_BYTES > record_size:
        msg = "the plaintext does not fit in one record"
        raise ValueError(msg)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    sealed = AESGCM(cek).encrypt(nonce, plaintext + _DELIMITER, None)
    header = salt + struct.pack("!IB", record_size, len(keyid)) + keyid
    return header + sealed


def encrypt(
    plaintext: bytes,
    p256dh: bytes,
    auth: bytes,
    *,
    sender_key: ec.EllipticCurvePrivateKey | None = None,
    salt: bytes | None = None,
) -> bytes:
    """The body of a push message carrying ``plaintext`` to the browser whose keys are ``p256dh``
    (uncompressed P-256 point) and ``auth`` (16 octets). ``sender_key`` and ``salt`` are fresh
    unless given (the RFC's examples give them). ``ValueError`` past ``MAX_PLAINTEXT``."""
    if len(plaintext) > MAX_PLAINTEXT:
        msg = f"a push message carries at most {MAX_PLAINTEXT} octets"
        raise ValueError(msg)
    browser = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), p256dh)
    ephemeral = sender_key or ec.generate_private_key(ec.SECP256R1())
    sender_public = ephemeral.public_key().public_bytes(
        Encoding.X962, PublicFormat.UncompressedPoint
    )
    shared = ephemeral.exchange(ec.ECDH(), browser)
    key_info = b"WebPush: info\x00" + p256dh + sender_public
    ikm = _hkdf(auth, shared, key_info, 32)
    return aes128gcm(plaintext, ikm, salt or os.urandom(SALT_BYTES), sender_public)
