"""Tags (``docs/requirements/tags.md``): making, renaming, colouring, ordering and deleting them,
only the user's own; the keyword each is kept as; a delete refused while a filter names it; a
search naming a tag the user has not."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select

from mailroom.accounts.handled import store_handled_mark
from mailroom.auth.users import create_user
from mailroom.mail import tags
from mailroom.models import Tag
from mailroom_core.mail import parse_handled
from tests.conftest import PASSWORD
from tests.test_api_accounts import added
from tests.test_api_filters import add_filter, rule_set

if TYPE_CHECKING:
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import User

URL = "/api/v1/mail/tags"


def created(client: TestClient, name: str, colour: str = "blue") -> dict[str, Any]:
    response = client.post(URL, json={"name": name, "colour": colour})
    assert response.status_code == 201, response.text
    answer: dict[str, Any] = response.json()
    return answer


def listed(client: TestClient) -> list[dict[str, Any]]:
    response = client.get(URL)
    assert response.status_code == 200, response.text
    rows: list[dict[str, Any]] = response.json()
    return rows


def refusal(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    assert api_client.get(URL).status_code == 401
    assert api_client.post(URL, json={"name": "Work", "colour": "blue"}).status_code == 401


def test_a_user_makes_renames_orders_and_deletes_tags(user_client: TestClient) -> None:
    work = created(user_client, "Work")
    trip = created(user_client, "Next trip", "teal")
    assert (work["keyword"], work["position"]) == ("work", 0)
    assert (trip["keyword"], trip["colour"], trip["position"]) == ("next_trip", "teal", 1)

    renamed = user_client.patch(f"{URL}/{work['id']}", json={"name": "Office", "colour": "rose"})
    assert renamed.status_code == 200, renamed.text
    assert (renamed.json()["name"], renamed.json()["colour"]) == ("Office", "rose")
    assert renamed.json()["keyword"] == "work"  # the keyword stays

    order = user_client.put(f"{URL}/order", json={"ids": [trip["id"], work["id"]]})
    assert [row["name"] for row in order.json()] == ["Next trip", "Office"]
    assert [row["name"] for row in listed(user_client)] == ["Next trip", "Office"]

    assert user_client.delete(f"{URL}/{trip['id']}").status_code == 204
    assert [(row["name"], row["position"]) for row in listed(user_client)] == [("Office", 0)]


def test_names_are_checked_and_kept_unique_ignoring_case(user_client: TestClient) -> None:
    created(user_client, "Work")
    assert refusal(user_client.post(URL, json={"name": "WORK", "colour": "blue"})) == (
        409,
        "tag_exists",
    )
    other = created(user_client, "Home")
    assert refusal(user_client.patch(f"{URL}/{other['id']}", json={"name": "work"})) == (
        409,
        "tag_exists",
    )
    for name in ("a/b", "INBOX", "[Gmail]/x", "  "):
        response = user_client.post(URL, json={"name": name, "colour": "blue"})
        assert refusal(response) == (400, "invalid_argument"), name
    assert user_client.post(URL, json={"name": "x", "colour": "purple"}).status_code == 422
    assert user_client.post(URL, json={"name": "x" * 41, "colour": "blue"}).status_code == 422


def test_a_name_that_makes_no_plain_keyword_gets_a_generated_one(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    account = added(user_client)
    store_handled_mark(db_session, user.id, account, parse_handled("keyword:done"))
    db_session.commit()
    accented = created(user_client, "Città")
    taken = created(user_client, "Done")
    for tag in (accented, taken):
        assert tag["keyword"].startswith("$MailroomTag-"), tag
        assert len(tag["keyword"]) == len("$MailroomTag-") + 8
    assert accented["keyword"] != taken["keyword"]


def test_a_label_another_tag_keeps_gets_a_number(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    account = added(user_client)
    store_handled_mark(db_session, user.id, account, parse_handled("label:Done"))
    db_session.commit()
    first = created(user_client, "Work")
    assert user_client.patch(f"{URL}/{first['id']}", json={"name": "Job"}).status_code == 200
    second = created(user_client, "WORK")
    done = created(user_client, "done")
    labels = dict(db_session.execute(select(Tag.id, Tag.label).where(Tag.user_id == user.id)).all())
    assert [labels[tag["id"]] for tag in (first, second, done)] == ["Work", "WORK 2", "done 2"]


def test_the_order_lists_every_tag_once(user_client: TestClient) -> None:
    one, two = created(user_client, "One"), created(user_client, "Two")
    for ids in ([one["id"]], [one["id"], one["id"]], [one["id"], two["id"], 999]):
        response = user_client.put(f"{URL}/order", json={"ids": ids})
        assert refusal(response) == (400, "invalid_order"), ids


def test_a_user_has_at_most_fifty_tags(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    db_session.add_all(
        Tag(
            user_id=user.id, name=f"t{n}", colour="gray", keyword=f"t{n}", label=f"t{n}", position=n
        )
        for n in range(tags.MAX_USER_TAGS)
    )
    db_session.commit()
    assert refusal(user_client.post(URL, json={"name": "One more", "colour": "blue"})) == (
        409,
        "too_many",
    )


def test_only_the_user_s_own_tags_are_reached(user_client: TestClient, db_session: Session) -> None:
    other = create_user(db_session, "other", PASSWORD)
    theirs = Tag(
        user_id=other.id,
        name="Theirs",
        colour="gray",
        keyword="theirs",
        label="Theirs",
        position=0,
    )
    db_session.add(theirs)
    db_session.commit()
    assert listed(user_client) == []
    assert user_client.patch(f"{URL}/{theirs.id}", json={"colour": "blue"}).status_code == 404
    assert user_client.delete(f"{URL}/{theirs.id}").status_code == 404
    response = user_client.post(
        "/api/v1/mail/messages/tag", json={"refs": ["x"], "add": [theirs.id]}
    )
    assert refusal(response) == (404, "tag_not_found")
    assert db_session.scalar(select(Tag.name).where(Tag.id == theirs.id)) == "Theirs"


@pytest.mark.parametrize("type_", ["has_tag", "lacks_tag", "add_tag", "remove_tag"])
def test_a_tag_a_filter_names_cannot_be_deleted(user_client: TestClient, type_: str) -> None:
    tag = created(user_client, "Work")
    account = added(user_client)
    made = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=rule_set())
    named = {"type": type_, "args": {"tag": "WORK"}}
    plain = {"type": "from_is", "args": {"addr": "boss@example.org"}}
    mark = {"type": "mark_as_read", "args": {}}
    spec = (
        {"criterion": {"and": [plain, named]}, "action": mark}
        if type_ in ("has_tag", "lacks_tag")
        else {"criterion": plain, "action": {"seq": [mark, named]}}
    )
    add_filter(user_client, made.json()["id"], "Boss", spec)

    refused = user_client.delete(f"{URL}/{tag['id']}")
    assert refusal(refused) == (409, "tag_in_use")
    assert refused.json()["detail"]["rule_sets"] == [
        {"id": made.json()["id"], "name": "Newsletters"}
    ]
    other = created(user_client, "Home")
    assert user_client.delete(f"{URL}/{other['id']}").status_code == 204


def test_a_search_naming_a_tag_the_user_has_not_is_refused(user_client: TestClient) -> None:
    created(user_client, "Work")
    response = user_client.post("/api/v1/mail/search", json={"query": "tag:Home"})
    assert refusal(response) == (400, "unknown_tag")
    response = user_client.post("/api/v1/mail/messages/count", json={"query": "-tag:home"})
    assert refusal(response) == (400, "unknown_tag")


def test_a_tag_change_names_one_tag_at_least_and_each_once(user_client: TestClient) -> None:
    tag = created(user_client, "Work")
    path = "/api/v1/mail/messages/tag"
    assert user_client.post(path, json={"refs": ["x"]}).status_code == 422
    both = {"refs": ["x"], "add": [tag["id"]], "remove": [tag["id"]]}
    assert user_client.post(path, json=both).status_code == 422


def test_ids_of_names_the_tags_kept_as_the_keywords_in_order() -> None:
    work = Tag(id=1, name="Work", keyword="work", label="Work", position=0)
    trip = Tag(id=2, name="Trip", keyword="$MailroomTag-ab12cd34", label="Trip", position=1)
    assert tags.ids_of([work, trip], ["\\Seen", "WORK"]) == [1]
    assert tags.ids_of([work, trip], ["$mailroomtag-AB12CD34", "work"]) == [1, 2]
    assert tags.ids_of([work, trip], []) == []
