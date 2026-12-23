"""Each identity's signatures (``docs/requirements/mail-client.md``, *Compose*): kept sanitised with
their text, only for the account's identities, only the user's own accounts, and forgotten with the
account and the user."""

from __future__ import annotations

import base64
import logging
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from mailroom.accounts.app_data import forget_user_accounts
from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.mail import signatures
from mailroom.models import IdentitySignature
from tests.test_api_accounts import added, new_account

if TYPE_CHECKING:
    import pytest
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import User


def _url(account_id: int) -> str:
    return f"/api/v1/accounts/{account_id}/signatures"


def _two_identities(client: TestClient) -> int:
    identities = [
        {"address": "me@example.org", "name": "Me", "default": True},
        {"address": "Alias@example.org", "name": "Alias"},
    ]
    return added(client, new_account("work", identities=identities))


def _rows(db_session: Session, user_id: int) -> list[IdentitySignature]:
    db_session.expire_all()
    return list(
        db_session.scalars(select(IdentitySignature).where(IdentitySignature.user_id == user_id))
    )


def _add(
    client: TestClient, account_id: int, address: str, name: str, text: str, *, default: bool = True
) -> Any:
    new = {"address": address, "name": name, "html": f"<p>{text}</p>", "default": default}
    answer = client.post(_url(account_id), json=new)
    assert answer.status_code == 201, answer.text
    return answer.json()


def _code(answer: Any, status: int) -> str:
    assert answer.status_code == status, answer.text
    code: str = answer.json()["detail"]["code"]
    return code


def _defaults(client: TestClient, account_id: int) -> list[tuple[str, bool]]:
    first = client.get(_url(account_id)).json()[0]
    return [(each["name"], each["default"]) for each in first["signatures"]]


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    new = {"address": "a@x.org", "name": "n", "html": "x", "default": True}
    assert api_client.get(_url(1)).status_code == 401
    assert api_client.post(_url(1), json=new).status_code == 401
    change = {"name": "n", "html": "x", "default": True}
    assert api_client.put(f"{_url(1)}/1", json=change).status_code == 401
    assert api_client.delete(f"{_url(1)}/1").status_code == 401


def test_a_signature_is_kept_sanitised_with_its_text(
    user_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    work = _two_identities(user_client)
    assert user_client.get(_url(work)).json() == [
        {"address": "me@example.org", "signatures": []},
        {"address": "Alias@example.org", "signatures": []},
    ]

    caplog.set_level(logging.INFO)
    html = (
        "<p onclick='x()'>Ada <b>Lovelace</b><script>alert(1)</script></p>"
        '<p><a href="https://ada.example">site</a> <a href="javascript:x()">j</a>'
        '<img src="https://tracker.example/p.gif"></p>'
        "<div data-mailroom-signature><p>nested</p></div>"
    )
    new = {"address": "alias@EXAMPLE.org", "name": " Formal ", "html": html, "default": True}
    answer = user_client.post(_url(work), json=new)
    assert answer.status_code == 201, answer.text
    kept = answer.json()
    assert (kept["name"], kept["default"]) == ("Formal", True)
    assert kept["html"] == (
        '<p>Ada <b>Lovelace</b></p><p><a href="https://ada.example">site</a> <a>j</a></p>'
        "<div><p>nested</p></div>"
    )
    assert kept["text"].split() == ["Ada", "Lovelace", "[site](https://ada.example)", "j", "nested"]
    assert user_client.get(_url(work)).json() == [
        {"address": "me@example.org", "signatures": []},
        {"address": "Alias@example.org", "signatures": [kept]},
    ]

    changed = user_client.put(
        f"{_url(work)}/{kept['id']}",
        json={"name": "Formal", "html": "<p onclick='x()'>Ada L.</p>", "default": True},
    )
    assert changed.json() == {**kept, "html": "<p>Ada L.</p>", "text": "Ada L."}
    for word in ("Lovelace", "Ada", "Formal", "example.org"):
        assert word not in caplog.text


def test_an_identity_has_at_most_one_default(user_client: TestClient) -> None:
    work = _two_identities(user_client)
    full = _add(user_client, work, "me@example.org", "Full", "Ada Lovelace")
    short = _add(user_client, work, "me@example.org", "Short", "A.", default=False)
    # Another identity's default is its own.
    assert _add(user_client, work, "alias@example.org", "Full", "Alias")["default"]
    assert _defaults(user_client, work) == [("Full", True), ("Short", False)]

    def change(signature: Any, *, default: bool) -> None:
        fields = {"name": signature["name"], "html": signature["html"], "default": default}
        answer = user_client.put(f"{_url(work)}/{signature['id']}", json=fields)
        assert answer.status_code == 200, answer.text

    change(short, default=True)
    assert _defaults(user_client, work) == [("Full", False), ("Short", True)]
    change(short, default=False)
    assert _defaults(user_client, work) == [("Full", False), ("Short", False)]
    change(full, default=True)
    assert user_client.delete(f"{_url(work)}/{full['id']}").status_code == 204
    assert _defaults(user_client, work) == [("Short", False)]
    _add(user_client, work, "me@example.org", "Full", "Ada Lovelace")
    _add(user_client, work, "me@example.org", "Formal", "Ada, Countess of Lovelace")
    assert _defaults(user_client, work) == [("Short", False), ("Full", False), ("Formal", True)]
    assert user_client.get(_url(work)).json()[1]["signatures"][0]["default"]


def test_a_signature_needs_text_and_a_name_of_its_own(user_client: TestClient) -> None:
    work = _two_identities(user_client)
    full = _add(user_client, work, "me@example.org", "Full", "Ada")
    short = _add(user_client, work, "me@example.org", "Short", "A.", default=False)
    _add(user_client, work, "alias@example.org", "full", "The alias has its own names")

    def new(**fields: str) -> Any:
        body = {"address": "me@example.org", "name": "New", "html": "<p>x</p>", **fields}
        return user_client.post(_url(work), json={**body, "default": False})

    assert _code(new(name="FULL"), 409) == "signature_name_taken"
    assert _code(new(html="<p> </p>"), 400) == "signature_empty"
    for wrong in ({"name": " "}, {"name": "x" * 61}, {"name": "a\x00b"}, {"html": "x" * 200_000}):
        assert new(**wrong).status_code == 422
    assert _code(new(html="x" * 20_001), 400) == "signature_too_long"

    def change(name: str, html: str) -> Any:
        return user_client.put(
            f"{_url(work)}/{short['id']}", json={"name": name, "html": html, "default": True}
        )

    assert _code(change("full", "<p>x</p>"), 409) == "signature_name_taken"
    assert _code(change("Short", "<p> </p>"), 400) == "signature_empty"
    assert change("SHORT", "<p>x</p>").json()["name"] == "SHORT"
    assert user_client.get(_url(work)).json()[0]["signatures"][0] == {**full, "default": False}

    for each in range(signatures.MAX_SIGNATURES - 2):
        assert new(name=f"More {each}").status_code == 201
    assert _code(new(), 409) == "too_many_signatures"


def _image(size: int, kind: str = "png") -> str:
    return f'<img src="data:image/{kind};base64,{base64.b64encode(b"x" * size).decode()}" alt="">'


def test_a_signature_carries_small_images_in_itself(user_client: TestClient) -> None:
    work = _two_identities(user_client)
    limit = signatures.MAX_SIGNATURE_IMAGE_BYTES

    def new(html: str) -> Any:
        fields = {"address": "me@example.org", "name": "Logo", "html": html, "default": False}
        return user_client.post(_url(work), json=fields)

    # The size counts each time an image shows, and nothing is kept of one refused.
    for html in (_image(limit + 1), _image(limit // 2 + 1) * 2):
        assert _code(new(f"<p>Ada</p>{html}"), 400) == "signature_images_too_large"
    assert _code(new(_image(8)), 400) == "signature_empty"
    remote = '<img src="https://x.example/logo.png"><img src="cid:image-1">'
    kept = new(f"<p>Ada</p>{_image(limit)}{_image(8, 'svg+xml')}{remote}")
    assert kept.status_code == 201, kept.text
    signature = kept.json()
    assert (signature["html"], signature["text"]) == (f"<p>Ada</p>{_image(limit)}", "Ada")
    # Saved again as it is, it stays as it is.
    fields = {"name": "Logo", "html": signature["html"], "default": False}
    again = user_client.put(f"{_url(work)}/{signature['id']}", json=fields)
    assert again.json() == signature


def test_only_the_accounts_identities_of_the_users_own_accounts(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    others = added(api_client, new_account("admin"))
    theirs = _add(api_client, others, "admin@example.org", "Theirs", "Admin")
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    mine = added(api_client, new_account("work"))
    home = added(api_client, new_account("home"))
    own = _add(api_client, mine, "work@example.org", "Mine", "Me")

    change = {"name": "n", "html": "x", "default": True}
    new = {"address": "admin@example.org", **change}
    assert api_client.get(_url(others)).status_code == 404
    assert api_client.post(_url(others), json=new).status_code == 404
    assert api_client.put(f"{_url(others)}/{theirs['id']}", json=change).status_code == 404
    assert api_client.delete(f"{_url(others)}/{theirs['id']}").status_code == 404
    assert _code(api_client.post(_url(mine), json=new), 404) == "identity_not_found"
    # Neither another user's nor another account's, through an account of the user's own.
    for account, signature in ((mine, theirs), (home, own)):
        url = f"{_url(account)}/{signature['id']}"
        assert _code(api_client.put(url, json=change), 404) == "signature_not_found"
        assert _code(api_client.delete(url), 404) == "signature_not_found"
    assert [row.name for row in _rows(db_session, user.id)] == ["Mine"]
    assert [row.name for row in _rows(db_session, admin.id)] == ["Theirs"]


def test_forgotten_with_the_account_and_the_user(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = _two_identities(user_client)
    home = added(user_client, new_account("home"))
    for account, address in ((work, "me@example.org"), (home, "home@example.org")):
        _add(user_client, account, address, "Full", "Ada")
        _add(user_client, account, address, "Short", "A.")
    assert {row.account_id for row in _rows(db_session, user.id)} == {work, home}

    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    assert [row.account_id for row in _rows(db_session, user.id)] == [home, home]

    forget_user_accounts(db_session, user.id)
    db_session.commit()
    assert _rows(db_session, user.id) == []


def test_a_signature_goes_below_the_text_in_a_marked_block() -> None:
    signature = signatures.Signature("<p>Ada</p>", "Ada")
    assert signatures.signed_text("Hi", signature) == "Hi\n\n-- \nAda"
    assert signatures.signed_text("", signature) == "-- \nAda"
    assert signatures.signed_text("Hi", None) == "Hi"
    assert signatures.signed_html("<p>Hi</p>", signature) == (
        "<p>Hi</p><div data-mailroom-signature><p>Ada</p></div>"
    )
    assert signatures.signed_html(None, signature) is None
