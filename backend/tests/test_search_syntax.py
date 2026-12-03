"""The search syntax's parser against the vectors the web client's parser is held to as well."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from mailroom.mail.search_syntax import (
    ParsedSearch,
    SearchSyntaxError,
    combined,
    parse_search,
    with_folder,
)

VECTORS = (
    Path(__file__).resolve().parents[2] / "web" / "src" / "test" / "search-syntax-vectors.json"
)


def _vectors() -> list[dict[str, Any]]:
    loaded: list[dict[str, Any]] = json.loads(VECTORS.read_text(encoding="utf-8"))
    return loaded


@pytest.mark.parametrize("vector", _vectors(), ids=lambda vector: repr(vector["input"]))
def test_the_parser_agrees_with_the_shared_vectors(vector: dict[str, Any]) -> None:
    if "error" in vector:
        with pytest.raises(SearchSyntaxError) as refused:
            parse_search(vector["input"])
        assert refused.value.code == vector["error"]
    else:
        assert parse_search(vector["input"]).as_json() == vector["parsed"]


def test_a_refusal_never_quotes_the_query() -> None:
    for query in ('from:"secret', "after:secret", "is:secret", "from:secret from:other"):
        with pytest.raises(SearchSyntaxError) as refused:
            parse_search(query)
        assert "secret" not in refused.value.message


def test_combined_keeps_what_both_ask_and_refuses_a_disagreement() -> None:
    fields = ParsedSearch(sender="ada", since=date(2026, 3, 1))
    both = combined(fields, parse_search("from:ada is:unread"), "differ")
    assert both == ParsedSearch(sender="ada", since=date(2026, 3, 1), unread=True)
    with pytest.raises(SearchSyntaxError) as refused:
        combined(fields, parse_search("from:bob"), "differ")
    assert (refused.value.code, refused.value.message) == ("conflict", "differ")


def test_with_folder_rewrites_only_the_in_terms() -> None:
    renames = {"Old": "New", "Old/Sub": "New/Sub", "Spaced": "Two words", "Plain": 'a"b'}

    def renamed(folder: str) -> str | None:
        return renames.get(folder, folder)

    assert (
        with_folder("from:in:Old IN:Old in:Old2 Old", renamed) == "from:in:Old in:New in:Old2 Old"
    )
    assert (
        with_folder('is:unread in:"Old/Sub" account:3', renamed) == "is:unread in:New/Sub account:3"
    )
    assert with_folder("in:Spaced", renamed) == 'in:"Two words"'
    # A folder the syntax cannot write keeps its term.
    assert with_folder("in:Plain", renamed) == "in:Plain"
    assert with_folder("account:3  in:Old  is:unread", lambda _: None) == "account:3  is:unread"
    assert with_folder("is:unread in:Old", lambda _: None) == "is:unread"
    assert parse_search(with_folder("in:Old subject:x", lambda _: "a:b")).folder == "a:b"
