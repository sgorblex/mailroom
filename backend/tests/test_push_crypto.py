"""Web Push encryption (RFC 8291, RFC 8188) and VAPID (RFC 8292) against the RFCs' own examples,
and the payload's shape and size."""

from __future__ import annotations

import base64
import json

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from mailroom.push import vapid
from mailroom.push.encryption import MAX_PLAINTEXT, aes128gcm, encrypt
from mailroom.push.keys import VapidKey
from mailroom.push.payload import PushPayload, encoded, for_device


def unb64(text: str) -> bytes:
    text = "".join(text.split())
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# RFC 8291, Section 5 and Appendix A: https://www.rfc-editor.org/rfc/rfc8291.txt
RFC8291_PLAINTEXT = b"When I grow up, I want to be a watermelon"
RFC8291_AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"
RFC8291_AS_PUBLIC = """BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIg
    Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"""
RFC8291_UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"
RFC8291_UA_PUBLIC = """BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-
    JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"""
RFC8291_SALT = "DGv6ra1nlYgDCS1FRnbzlw"
RFC8291_AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
RFC8291_BODY = """DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
    mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
    pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"""
RFC8291_IKM = "S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg"

# RFC 8188, Section 3.1: https://www.rfc-editor.org/rfc/rfc8188.txt
RFC8188_PLAINTEXT = b"I am the walrus"
RFC8188_IKM = "yqdlZ-tYemfogSmv7Ws5PQ"
RFC8188_BODY = """I1BsxtFttlv3u_Oo94xnmwAAEAAA-NAVub2qFgBEuQKRapoZu-IxkIva3MEB1PD-
    ly8Thjg"""

# RFC 8292, Section 2.4: https://www.rfc-editor.org/rfc/rfc8292.txt
RFC8292_TOKEN = """eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3
    B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1ha
    Wx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_H
    LGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA"""
RFC8292_KEY = """BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dR
    uU_RCPCfA5aq9ojSwk5Y2EmClBPs"""


def private_key(scalar: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(unb64(scalar), "big"), ec.SECP256R1())


def point(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def jwt_verifies(token: str, public_key: bytes) -> bool:
    """A JWS ES256 compact token's signature (``r ‖ s``) checked with the uncompressed point."""
    signing_input, _, signature = "".join(token.split()).rpartition(".")
    raw = unb64(signature)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public_key)
    try:
        key.verify(der, signing_input.encode("ascii"), ec.ECDSA(SHA256()))
    except InvalidSignature:
        return False
    return True


def decrypt(body: bytes, ua_private: ec.EllipticCurvePrivateKey, auth: bytes) -> bytes:
    """What a browser does with a push message (RFC 8291, Section 3.4, the user agent's side)."""
    salt, record_size, id_length = body[:16], int.from_bytes(body[16:20], "big"), body[20]
    as_public = body[21 : 21 + id_length]
    assert record_size == 4096
    sender = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_public)
    shared = ua_private.exchange(ec.ECDH(), sender)
    info = b"WebPush: info\x00" + point(ua_private) + as_public
    ikm = HKDF(algorithm=SHA256(), length=32, salt=auth, info=info).derive(shared)
    cek = HKDF(SHA256(), 16, salt, b"Content-Encoding: aes128gcm\x00").derive(ikm)
    nonce = HKDF(SHA256(), 12, salt, b"Content-Encoding: nonce\x00").derive(ikm)
    plain = AESGCM(cek).decrypt(nonce, body[21 + id_length :], None)
    assert plain.endswith(b"\x02")
    return plain[:-1]


# The RFCs' examples


def test_rfc8291s_example_encrypts_to_its_body() -> None:
    sender = private_key(RFC8291_AS_PRIVATE)
    assert point(sender) == unb64(RFC8291_AS_PUBLIC)
    assert point(private_key(RFC8291_UA_PRIVATE)) == unb64(RFC8291_UA_PUBLIC)
    body = encrypt(
        RFC8291_PLAINTEXT,
        unb64(RFC8291_UA_PUBLIC),
        unb64(RFC8291_AUTH),
        sender_key=sender,
        salt=unb64(RFC8291_SALT),
    )
    assert body == unb64(RFC8291_BODY)
    # Header, plaintext, delimiter and tag; Section 5's Content-Length says 145, one too many.
    assert len(body) == 86 + len(RFC8291_PLAINTEXT) + 1 + 16 == 144


def test_rfc8291s_intermediate_ikm_gives_its_body_through_rfc8188s_coding() -> None:
    body = aes128gcm(
        RFC8291_PLAINTEXT, unb64(RFC8291_IKM), unb64(RFC8291_SALT), unb64(RFC8291_AS_PUBLIC)
    )
    assert body == unb64(RFC8291_BODY)


def test_rfc8188s_single_record_example() -> None:
    expected = unb64(RFC8188_BODY)
    body = aes128gcm(RFC8188_PLAINTEXT, unb64(RFC8188_IKM), expected[:16], b"")
    assert body == expected
    # The text says 54 octets; its base64url is 53 (21 + 15 + 1 + 16).
    assert len(body) == 53


def test_rfc8292s_example_token_verifies_with_its_key_as_ours_do() -> None:
    assert jwt_verifies(RFC8292_TOKEN, unb64(RFC8292_KEY))
    tampered = "".join(RFC8292_TOKEN.split()).replace("eyJhdWQi", "eyJhdWqi", 1)
    assert not jwt_verifies(tampered, unb64(RFC8292_KEY))


# Ours


def test_a_message_opens_with_the_browsers_keys_and_each_is_new() -> None:
    browser = ec.generate_private_key(ec.SECP256R1())
    auth = bytes(range(16))
    first = encrypt(b'{"kind":"test"}', point(browser), auth)
    second = encrypt(b'{"kind":"test"}', point(browser), auth)
    assert first[:16] != second[:16]  # salt
    assert first[21:86] != second[21:86]  # the sender's one-time key
    assert decrypt(first, browser, auth) == b'{"kind":"test"}'
    with pytest.raises(ValueError, match="at most"):
        encrypt(bytes(MAX_PLAINTEXT + 1), point(browser), auth)
    assert len(encrypt(bytes(MAX_PLAINTEXT), point(browser), auth)) == 4096


def test_the_vapid_header_carries_a_token_for_the_push_services_origin() -> None:
    private = ec.generate_private_key(ec.SECP256R1())
    key = VapidKey(point(private), private)
    header = vapid.authorization(
        key, "https://fcm.googleapis.com/fcm/send/abc", sub="https://mail.example.org"
    )
    scheme, _, params = header.partition(" ")
    assert scheme == "vapid"
    fields = dict(part.strip().split("=", 1) for part in params.split(","))
    assert unb64(fields["k"]) == key.public_key
    token = fields["t"]
    assert jwt_verifies(token, key.public_key)
    head, claims = (json.loads(unb64(part)) for part in token.split(".")[:2])
    assert head == {"typ": "JWT", "alg": "ES256"}
    assert claims["aud"] == "https://fcm.googleapis.com"
    assert claims["sub"] == "https://mail.example.org"
    assert 0 < claims["exp"] - vapid.time.time() <= 24 * 3600
    other = ec.generate_private_key(ec.SECP256R1())
    assert not jwt_verifies(token, point(other))


@pytest.mark.parametrize(
    ("configured", "public_url", "expected"),
    [
        (
            "mailto:postmaster@example.org",
            "https://mail.example.org",
            "mailto:postmaster@example.org",
        ),
        ("https://example.org/contact", None, "https://example.org/contact"),
        ("", "https://mail.example.org", "https://mail.example.org"),
        ("not a uri", "https://mail.example.org", "https://mail.example.org"),
        ("http://example.org", None, None),
        ("", "http://127.0.0.1:5180", None),
        ("", None, None),
    ],
)
def test_the_contact_is_the_setting_else_the_instances_https_origin(
    monkeypatch: pytest.MonkeyPatch, configured: str, public_url: str | None, expected: str | None
) -> None:
    monkeypatch.setenv(vapid.PUSH_CONTACT_ENV, configured)
    if public_url is None:
        monkeypatch.delenv("MAILROOM_PUBLIC_URL", raising=False)
    else:
        monkeypatch.setenv("MAILROOM_PUBLIC_URL", public_url)
    assert vapid.push_contact() == expected


# The payload


def test_a_device_that_hides_content_gets_no_sender_or_subject() -> None:
    payload = PushPayload(
        kind="new_mail",
        title="Ada Lovelace",
        body="The engine's notes",
        tag="mail:1",
        url="/mail/1",
        data={"from": "ada@example.org"},
    )
    assert for_device(payload, hide_content=False) == payload
    hidden = json.loads(encoded(for_device(payload, hide_content=True)))
    assert hidden == {
        "kind": "new_mail",
        "title": "",
        "body": "",
        "tag": "mail:1",
        "url": "/mail/1",
        "hidden": True,
        "data": {},
    }
    assert b"Ada" not in encoded(for_device(payload, hide_content=True))


def test_a_long_payload_is_cut_body_first_to_fit_one_message() -> None:
    long = PushPayload(kind="new_mail", title="T" * 100, body="é" * 3000 + '"' * 500, tag="t")
    raw = encoded(long)
    assert len(raw) <= MAX_PLAINTEXT
    shown = json.loads(raw)
    assert shown["title"] == "T" * 100
    assert shown["body"].endswith("…")
    assert len(raw) > MAX_PLAINTEXT - 8  # as much as fits is kept
    both = PushPayload(kind="new_mail", title="界" * 2000, body="x" * 2000)
    shown = json.loads(encoded(both))
    assert shown["body"] == ""
    assert shown["title"].endswith("…")
    assert len(encoded(both)) <= MAX_PLAINTEXT
    short = PushPayload(kind="test", title="Hi")
    assert json.loads(encoded(short))["title"] == "Hi"
    previewed = PushPayload(
        kind="new_mail", title="Ada", body="Hi", data={"ref": "r" * 3000, "preview": "p" * 3000}
    )
    shown = json.loads(encoded(previewed))
    assert shown["body"] == "Hi"
    assert shown["data"]["preview"].endswith("…")
    assert len(encoded(previewed)) <= MAX_PLAINTEXT
    with pytest.raises(ValueError, match="data"):
        encoded(PushPayload(kind="test", title="", data={"x": "y" * 5000}))


@pytest.mark.parametrize(
    ("change", "match"),
    [
        ({"url": "https://elsewhere.example"}, "url"),
        ({"url": "//elsewhere.example"}, "url"),
        ({"tag": "t" * 65}, "tag"),
    ],
)
def test_a_payload_opens_only_the_app_s_pages(change: dict[str, str], match: str) -> None:
    with pytest.raises(ValueError, match=match):
        PushPayload(kind="test", title="", **change)  # type: ignore[arg-type]
