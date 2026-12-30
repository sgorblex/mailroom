"""The image proxy (``mailroom.mail.image_proxy`` and ``GET /api/v1/mail/images/{token}``): sealed
tokens, the raster check, and the route answered on an ``httpx.MockTransport`` with a fake
resolver, so nothing reaches the network."""

from __future__ import annotations

import functools
import ipaddress
import logging
import socket
import time
from typing import TYPE_CHECKING, Any

import httpx
import pytest

from mailroom.mail import image_proxy
from mailroom.mail.image_proxy import (
    MAX_IMAGE_BYTES,
    MAX_TOKEN_CHARS,
    MAX_URL_BYTES,
    PROXY_PATH,
    USER_AGENT,
    image_key,
    image_token,
    opened_token,
    proxied_images,
    raster_type,
)
from mailroom.net.safe_fetch import safe_fetch
from tests.support.http import streamed

if TYPE_CHECKING:
    from collections.abc import Callable

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import Session

    from mailroom.models import User
    from mailroom_core.net import IpAddress

KEY = image_key(bytes(range(32)))
OTHER_KEY = image_key(bytes(range(1, 33)))
NOW = 1_800_000_000.0
"""On the hour, so the expiry is 25 hours on."""
URL = "https://images.example.org/logo.png?u=reader"

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 32
GIF = b"GIF89a" + b"\x00" * 32
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 32
AVIF = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf" + b"\x00" * 16
AVIF_COMPATIBLE = b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avifmiaf" + b"\x00" * 16
HEIC = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 16
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

ZONE: dict[str, list[str]] = {
    "images.example.org": ["93.184.215.14"],
    "inside.example.org": ["10.0.0.5"],
}


async def fake_resolver(host: str) -> list[IpAddress]:
    if host not in ZONE:
        raise socket.gaierror(socket.EAI_NONAME, "unknown")
    return [ipaddress.ip_address(address) for address in ZONE[host]]


def offline(monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], Any]) -> None:
    """``fetch_image``'s ``safe_fetch`` answered by ``handler`` and ``fake_resolver``."""
    monkeypatch.setattr(
        image_proxy,
        "safe_fetch",
        functools.partial(safe_fetch, resolver=fake_resolver, transport=streamed(handler)),
    )


def answering(body: bytes, status: int = 200, **headers: str) -> Callable[[httpx.Request], Any]:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, headers=headers, content=body)

    return handler


def unreachable(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"fetched {request.url}")


# Tokens


def test_a_token_opens_to_its_user_and_url() -> None:
    token = image_token(KEY, 42, URL, NOW)
    assert token is not None
    assert token.startswith("42.")
    assert opened_token(KEY, token, NOW) == (42, URL, False)


def test_a_held_token_says_so_and_is_another() -> None:
    held = image_token(KEY, 42, URL, NOW, held=True)
    assert held is not None
    assert held != image_token(KEY, 42, URL, NOW)
    assert opened_token(KEY, held, NOW) == (42, URL, True)


def test_a_token_shows_no_part_of_its_url() -> None:
    token = image_token(KEY, 42, URL, NOW)
    assert token is not None
    for part in ("images", "example", "logo", "reader"):
        assert part not in token


def test_a_token_is_the_same_within_the_hour_and_differs_after() -> None:
    first = image_token(KEY, 42, URL, NOW)
    assert image_token(KEY, 42, URL, NOW + 3599) == first
    assert image_token(KEY, 42, URL, NOW + 3600) != first
    assert image_token(KEY, 42, URL + "x", NOW) != first
    assert image_token(KEY, 43, URL, NOW) != first


def test_a_token_lasts_until_the_end_of_the_hour_a_day_on() -> None:
    made_late = NOW + 3599
    token = image_token(KEY, 42, URL, made_late)
    assert token is not None
    expires = NOW + 25 * 3600
    assert opened_token(KEY, token, expires - 1) == (42, URL, False)
    assert opened_token(KEY, token, expires) is None


def test_a_token_opens_only_under_its_key_for_its_user() -> None:
    token = image_token(KEY, 42, URL, NOW)
    assert token is not None
    assert opened_token(OTHER_KEY, token, NOW) is None
    _user, _dot, sealed = token.partition(".")
    assert opened_token(KEY, f"43.{sealed}", NOW) is None


def test_an_altered_token_does_not_open() -> None:
    token = image_token(KEY, 42, URL, NOW)
    assert token is not None
    # A last character whose spare bits base64 drops decodes to the same bytes: the same token.
    for i in range(3, len(token)):
        flipped = "A" if token[i] != "A" else "B"
        altered = token[:i] + flipped + token[i + 1 :]
        assert opened_token(KEY, altered, NOW) in (None, (42, URL, False)), i
    assert opened_token(KEY, token[:-4], NOW) is None
    assert opened_token(KEY, token + "AAAA", NOW) is None


@pytest.mark.parametrize(
    "token",
    ["", ".", "42", "42.", "x.AAAA", "042.AAAA", "-1.AAAA", "42.AA AA", "42.AA+A", "42.AAA="],
)
def test_a_malformed_token_does_not_open(token: str) -> None:
    assert opened_token(KEY, token, NOW) is None


def test_a_url_over_the_cap_makes_no_token_and_the_longest_fits_the_route() -> None:
    assert image_token(KEY, 42, "https://e.org/" + "a" * MAX_URL_BYTES, NOW) is None
    longest = "https://e.org/" + "a" * (MAX_URL_BYTES - len("https://e.org/"))
    token = image_token(KEY, 2**53, longest, NOW, held=True)
    assert token is not None
    assert len(token) <= MAX_TOKEN_CHARS
    assert opened_token(KEY, token, NOW) == (2**53, longest, True)


def test_the_html_view_serves_each_image_from_the_proxy_or_not_at_all() -> None:
    proxied = proxied_images(KEY, 42, NOW)(URL)
    assert proxied is not None
    assert proxied.startswith(PROXY_PATH)
    assert opened_token(KEY, proxied.removeprefix(PROXY_PATH), NOW) == (42, URL, False)
    assert proxied_images(KEY, 42, NOW)("https://e.org/" + "a" * MAX_URL_BYTES) is None
    assert proxied_images(None, 42, NOW)(URL) is None


# The raster check


@pytest.mark.parametrize(
    ("data", "kind"),
    [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (GIF, "image/gif"),
        (WEBP, "image/webp"),
        (AVIF, "image/avif"),
        (AVIF_COMPATIBLE, "image/avif"),
    ],
)
def test_raster_images_are_known_by_their_bytes(data: bytes, kind: str) -> None:
    assert raster_type(data) == kind


@pytest.mark.parametrize(
    "data", [SVG, b"<html><body>x</body></html>", HEIC, b"%PDF-1.7", b"", b"\x00" * 64]
)
def test_anything_else_is_no_raster_image(data: bytes) -> None:
    assert raster_type(data) is None


# The route


def path(token: str | None) -> str:
    assert token is not None
    return f"{PROXY_PATH}{token}"


@pytest.fixture
def keyed(application: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(application.state, "image_key", KEY)


def token_for(user: User, url: str = URL) -> str | None:
    return image_token(KEY, user.id, url, time.time())


@pytest.mark.usefixtures("keyed")
def test_the_image_is_served_without_a_session(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            headers={
                "Content-Type": "text/html",
                "Set-Cookie": "tracker=1",
                "Content-Security-Policy": "img-src *",
                "Access-Control-Allow-Origin": "*",
            },
            content=PNG,
        )

    offline(monkeypatch, handler)
    answer = api_client.get(path(token_for(user)))
    assert answer.status_code == 200
    assert answer.content == PNG
    assert answer.headers["Content-Type"] == "image/png"
    assert answer.headers["Content-Security-Policy"] == "default-src 'none'; sandbox"
    assert answer.headers["X-Content-Type-Options"] == "nosniff"
    assert answer.headers["Referrer-Policy"] == "no-referrer"
    assert answer.headers["Cache-Control"] == "private, max-age=86400"
    assert "set-cookie" not in answer.headers
    assert "access-control-allow-origin" not in answer.headers
    (request,) = seen
    assert request.headers["Host"] == "images.example.org"
    assert request.url.params["u"] == "reader"
    assert request.headers["User-Agent"] == USER_AGENT
    assert request.headers["Accept"].startswith("image/avif")
    for header in ("Cookie", "Referer", "Authorization", "X-Forwarded-For"):
        assert header not in request.headers


@pytest.mark.usefixtures("keyed")
def test_an_http_image_is_fetched_on_port_80(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=GIF)

    offline(monkeypatch, handler)
    answer = api_client.get(path(token_for(user, "http://images.example.org/p.gif")))
    assert (answer.status_code, answer.headers["Content-Type"]) == (200, "image/gif")
    assert seen[0].url.scheme == "http"
    assert seen[0].url.port in (None, 80)


def refusal(answer: httpx.Response) -> tuple[int, str, str]:
    return answer.status_code, answer.json()["detail"]["code"], answer.headers["Cache-Control"]


@pytest.mark.usefixtures("keyed")
def test_a_token_that_does_not_open_is_not_found(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    offline(monkeypatch, unreachable)
    token = token_for(user)
    assert token is not None
    other = image_token(OTHER_KEY, user.id, URL, NOW + 10**6)
    expired = image_token(KEY, user.id, URL, 0)
    for wrong in (other, expired, f"{user.id + 1}.{token.partition('.')[2]}", "1.AAAA"):
        assert refusal(api_client.get(path(wrong))) == (404, "not_found", "private, no-store")


@pytest.mark.usefixtures("keyed")
def test_a_token_whose_user_is_gone_is_not_found(
    api_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    offline(monkeypatch, unreachable)
    token = token_for(user)
    db_session.delete(user)
    db_session.flush()
    assert refusal(api_client.get(path(token))) == (404, "not_found", "private, no-store")


def test_without_the_secrets_key_nothing_opens(
    api_client: TestClient,
    application: FastAPI,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(application.state, "image_key", None)
    offline(monkeypatch, unreachable)
    assert refusal(api_client.get(path(token_for(user))))[:2] == (404, "not_found")


@pytest.mark.usefixtures("keyed")
@pytest.mark.parametrize(
    ("url", "code"),
    [
        ("https://inside.example.org/a.png", "image_refused"),
        ("https://127.0.0.1/a.png", "image_refused"),
        ("http://[::1]/a.png", "image_refused"),
        ("https://169.254.169.254/latest/meta-data", "image_refused"),
        ("https://images.example.org:8443/a.png", "image_refused"),
        ("http://images.example.org:443/a.png", "image_refused"),
        ("https://user:pw@images.example.org/a.png", "image_refused"),
        ("ftp://images.example.org/a.png", "image_refused"),
        ("file:///etc/passwd", "image_refused"),
        ("https://nowhere.example.org/a.png", "image_unavailable"),
    ],
)
def test_an_address_safe_fetch_refuses_is_never_fetched(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch, url: str, code: str
) -> None:
    offline(monkeypatch, unreachable)
    assert refusal(api_client.get(path(token_for(user, url)))) == (502, code, "private, no-store")


@pytest.mark.usefixtures("keyed")
def test_redirects_are_followed_three_times_each_vetted(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    def hops(request: httpx.Request) -> httpx.Response:
        step = int(request.url.path.strip("/") or 0)
        if step < 3:
            return httpx.Response(302, headers={"Location": f"/{step + 1}"})
        return httpx.Response(200, content=PNG)

    offline(monkeypatch, hops)
    assert api_client.get(path(token_for(user, "https://images.example.org/"))).status_code == 200

    def loop(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "/again"})

    offline(monkeypatch, loop)
    answer = api_client.get(path(token_for(user)))
    assert refusal(answer)[:2] == (502, "image_refused")

    def inside(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://inside.example.org/a.png"})

    offline(monkeypatch, inside)
    assert refusal(api_client.get(path(token_for(user))))[:2] == (502, "image_refused")


@pytest.mark.usefixtures("keyed")
@pytest.mark.parametrize(
    ("handler", "code"),
    [
        (answering(SVG, **{"Content-Type": "image/svg+xml"}), "image_not_raster"),
        (answering(b"<html>x</html>", **{"Content-Type": "image/png"}), "image_not_raster"),
        (answering(PNG, 404), "image_unavailable"),
        (answering(PNG, 500), "image_unavailable"),
        (answering(PNG, 204), "image_unavailable"),
        (answering(PNG + b"\x00" * MAX_IMAGE_BYTES), "image_too_large"),
        (answering(PNG, **{"Content-Encoding": "gzip"}), "image_unavailable"),
    ],
)
def test_only_a_raster_image_within_the_limits_is_served(
    api_client: TestClient,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    handler: Callable[[httpx.Request], Any],
    code: str,
) -> None:
    offline(monkeypatch, handler)
    with caplog.at_level(logging.INFO, logger="mailroom.api.routes.mail.images"):
        answer = api_client.get(path(token_for(user)))
    assert refusal(answer) == (502, code, "private, no-store")
    (record,) = [r for r in caplog.records if r.getMessage() == "mail_image_failed"]
    assert (record.user_id, record.code) == (user.id, code)  # type: ignore[attr-defined]
    assert "example" not in str(record.__dict__)


@pytest.mark.usefixtures("keyed")
def test_a_server_that_does_not_answer_in_time_is_unavailable(
    api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    offline(monkeypatch, slow)
    assert refusal(api_client.get(path(token_for(user))))[:2] == (502, "image_unavailable")


def test_a_token_over_the_longest_is_refused_before_it_is_read(api_client: TestClient) -> None:
    assert api_client.get(path("1." + "A" * MAX_TOKEN_CHARS)).status_code == 422
