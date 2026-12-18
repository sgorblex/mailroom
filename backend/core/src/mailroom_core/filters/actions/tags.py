"""Actions that put the user's tags on messages and take them off (docs/requirements/tags.md)."""

from __future__ import annotations

from typing import TYPE_CHECKING

from mailroom_core.filters.actions.action import Action
from mailroom_core.mail import MailError, resolve_tag, store_tags

if TYPE_CHECKING:
    from collections.abc import Sequence

    from mailroom_core.filters.selected import Selected


class AddTag(Action):
    """Put the tag kept as `tag`, its keyword, on messages; `unsupported` where the account
    keeps no tags, `invalid_argument` on Gmail for a keyword that is none of the user's tags."""

    spec_type = "add_tag"

    def __init__(self, tag: str) -> None:
        """Put on the tag kept as the keyword `tag`."""

        def func(selected: Selected, uids: Sequence[int]) -> None:
            context = selected.context
            found = resolve_tag(context, tag)
            selected.changes()
            store_tags(context, uids, add=[found])

        super().__init__(func, name=f"add tag {tag}")


class RemoveTag(Action):
    """Take the tag kept as `tag`, its keyword, off messages; refused as `AddTag` is, and in the
    folder of its own Gmail label, which removing it would take the messages out of, before the
    actions that follow."""

    spec_type = "remove_tag"

    def __init__(self, tag: str) -> None:
        """Take off the tag kept as the keyword `tag`."""

        def func(selected: Selected, uids: Sequence[int]) -> None:
            context = selected.context
            found = resolve_tag(context, tag)
            if context.gmail and found.label.casefold() == context.path.casefold():
                raise MailError(
                    "invalid_argument", "A filter cannot remove a tag in its own label's folder."
                )
            selected.changes()
            store_tags(context, uids, remove=[found])

        super().__init__(func, name=f"remove tag {tag}")
