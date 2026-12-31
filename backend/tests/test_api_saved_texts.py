"""The user's saved texts (``docs/requirements/mail-client.md``, *Saved texts*)."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from sqlalchemy import delete

from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.mail import saved_texts
from mailroom.models import User

if TYPE_CHECKING:
    import pytest
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

URL = "/api/v1/mail/saved-texts"


def _add(client: TestClient, name: str, html: str = "<p>Hello</p>") -> Any:
    answer = client.post(URL, json={"name": name, "html": html})
    assert answer.status_code == 201, answer.text
    return answer.json()


def _code(answer: Any, status: int) -> str:
    assert answer.status_code == status, answer.text
    code: str = answer.json()["detail"]["code"]
    return code


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    body = {"name": "n", "html": "<p>x</p>"}
    assert api_client.get(URL).status_code == 401
    assert api_client.post(URL, json=body).status_code == 401
    assert api_client.put(f"{URL}/1", json=body).status_code == 401
    assert api_client.delete(f"{URL}/1").status_code == 401


def test_one_is_kept_sanitised_with_its_text(
    user_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    html = (
        '<p style="margin: 0" onclick="x()">Dear <b>{{ name }}</b><script>x()</script></p>'
        '<p style="margin: 0">see <a href="https://a.example">this</a>'
        '<img src="https://a.example/p.gif"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'
        "</p><div data-mailroom-signature>me</div>"
    )
    kept = _add(user_client, " Greeting ", html)
    assert kept["name"] == "Greeting"
    assert "Dear <b>{{ name }}</b>" in kept["html"]
    for gone in ("script", "onclick", "<img", "data-mailroom-signature"):
        assert gone not in kept["html"]
    assert kept["text"].startswith("Dear {{ name }}\nsee ")
    assert user_client.get(URL).json() == [kept]
    assert "Dear" not in caplog.text
    assert "Greeting" not in caplog.text


def test_they_are_listed_by_name_changed_and_removed(user_client: TestClient) -> None:
    second, first = _add(user_client, "beta"), _add(user_client, "Alpha")
    assert [each["name"] for each in user_client.get(URL).json()] == ["Alpha", "beta"]
    at = f"{URL}/{second['id']}"
    changed = user_client.put(at, json={"name": "BETA", "html": "<p>New</p>"})
    assert changed.json() == {
        "id": second["id"],
        "name": "BETA",
        "html": "<p>New</p>",
        "text": "New",
    }
    assert user_client.delete(at).status_code == 204
    assert user_client.get(URL).json() == [first]
    assert _code(user_client.delete(at), 404) == "saved_text_not_found"
    again = user_client.put(at, json={"name": "x", "html": "<p>x</p>"})
    assert _code(again, 404) == "saved_text_not_found"


def test_what_cannot_be_kept_is_refused(
    user_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept, other = _add(user_client, "Hello"), _add(user_client, "Other")

    def add(name: str, html: str = "<p>x</p>") -> Any:
        return user_client.post(URL, json={"name": name, "html": html})

    assert _code(add("hELLO"), 409) == "saved_text_name_taken"
    renamed = user_client.put(f"{URL}/{other['id']}", json={"name": "hello", "html": "<p>x</p>"})
    assert _code(renamed, 409) == "saved_text_name_taken"
    assert _code(add("Blank", "<p> <br></p>"), 400) == "saved_text_empty"
    for name in ("", "  ", "a\nb", "a" * (saved_texts.MAX_NAME + 1)):
        assert add(name).status_code == 422
    assert add("Long", "x" * (saved_texts.MAX_HTML + 1)).status_code == 422
    monkeypatch.setattr(saved_texts, "MAX_SAVED_TEXTS", 2)
    assert _code(add("Third"), 409) == "too_many"
    assert user_client.get(URL).json() == [kept, other]


def test_another_users_are_out_of_reach_and_go_with_them(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = _add(api_client, "Mine")
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    assert api_client.get(URL).json() == []
    at = f"{URL}/{theirs['id']}"
    change = api_client.put(at, json={"name": "x", "html": "<p>x</p>"})
    assert _code(change, 404) == "saved_text_not_found"
    assert _code(api_client.delete(at), 404) == "saved_text_not_found"
    _add(api_client, "Mine")

    user_id, admin_id = user.id, admin.id
    db_session.execute(delete(User).where(User.id == user_id))
    db_session.commit()
    assert saved_texts.saved_texts_of(db_session, user_id) == []
    assert len(saved_texts.saved_texts_of(db_session, admin_id)) == 1
