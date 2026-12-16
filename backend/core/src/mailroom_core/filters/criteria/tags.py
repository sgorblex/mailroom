"""Criteria on the user's tags (docs/requirements/tags.md)."""

from __future__ import annotations

from typing import TYPE_CHECKING

from mailroom_core.filters.criteria.criterion import Criterion
from mailroom_core.filters.query import Q
from mailroom_core.mail import TagKey

if TYPE_CHECKING:
    from mailroom_core.filters.message import Message


def _holds(msg: Message, keyword: str) -> bool:
    """Whether the message holds the tag kept as `keyword`: one of the user's tags it was read
    holding, or, for a keyword that is none of them, the keyword among its flags."""
    wanted = keyword.lower()
    return any(tag.lower() == wanted for tag in msg.tags) or any(
        flag.lower() == wanted.encode() for flag in msg.flags
    )


class HasTag(Criterion):
    """Match messages holding the tag kept as `tag`, its keyword, as the account keeps it."""

    spec_type = "has_tag"

    def __init__(self, tag: str) -> None:
        """Match the tag kept as the keyword `tag`."""
        super().__init__(lambda msg: _holds(msg, tag), Q(TagKey(tag)), is_efficient=True)


class LacksTag(Criterion):
    """Match messages not holding the tag kept as `tag`, its keyword, as the account keeps
    it."""

    spec_type = "lacks_tag"

    def __init__(self, tag: str) -> None:
        """Match absence of the tag kept as the keyword `tag`."""
        super().__init__(
            lambda msg: not _holds(msg, tag), Q(TagKey(tag, held=False)), is_efficient=True
        )
