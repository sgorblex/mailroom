"""Tags (``docs/requirements/tags.md``): listing the user's, and tagging and untagging messages
by the tags' names, over ``mailroom.mail.tags`` and ``service.tag`` as the web's routes
(``GET /mail/tags``, ``POST /mail/messages/tag``). Agents cannot make, rename or delete tags:
the user does that in Mailroom."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final, Self

from pydantic import Field, model_validator

from mailroom.mail import service, tags
from mailroom.mcp.tool import READ, Arguments, JsonObject, Tool
from mailroom.mcp.tools.mail_organize import ORGANIZE_IDEMPOTENT, Refs, organize_answer
from mailroom_core.mail import MAX_TAG_NAME, MAX_TAGS

if TYPE_CHECKING:
    from mcp import types

    from mailroom.mcp.tool import ToolCall

TagName = Annotated[str, Field(min_length=1, max_length=MAX_TAG_NAME)]
TagNames = Annotated[
    list[TagName],
    Field(
        default_factory=list,
        max_length=MAX_TAGS,
        description="Tag names, as the user gave them (any case).",
    ),
]


class TagsListArguments(Arguments):
    pass


class MessagesTagArguments(Arguments):
    refs: Refs
    add: TagNames
    remove: TagNames

    @model_validator(mode="after")
    def _some_once(self) -> Self:
        both = [name.strip().lower() for name in (*self.add, *self.remove)]
        if not both:
            raise ValueError("Give a tag to add or remove.")
        if len(both) > MAX_TAGS:
            raise ValueError(f"Add and remove at most {MAX_TAGS} tags together.")
        if len(set(both)) < len(both):
            raise ValueError("Each tag is added or removed once.")
        return self


async def _tags_list(_args: TagsListArguments, call: ToolCall) -> JsonObject:
    listed = await call.db(lambda db: tags.tags_of(db, call.user_id))
    return {
        "tags": [{"name": tag.name, "colour": tag.colour, "keyword": tag.keyword} for tag in listed]
    }


async def _messages_tag(args: MessagesTagArguments, call: ToolCall) -> types.CallToolResult:
    held = await call.db(lambda db: tags.tags_of(db, call.user_id))
    add, remove = tags.ids_named(held, args.add), tags.ids_named(held, args.remove)
    result = await call.thread(
        lambda: service.tag(
            call.ctx, call.user_id, args.refs, add=add, remove=remove, origin=call.origin
        )
    )
    return organize_answer(result, tag_names=tags.names_by_keyword(held))


MAIL_TAGS_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="tags_list",
        title="List tags",
        description=(
            "The user's tags, in their order: each one's name, colour and keyword (what a "
            "filter's has_tag, lacks_tag, add_tag and remove_tag name it by). The user makes, "
            "renames and deletes tags in Mailroom; messages_tag puts them on messages, and "
            "tag:<name> in a search finds the messages holding one."
        ),
        group="mail_read",
        arguments=TagsListArguments,
        hints=READ,
        run=_tags_list,
    ),
    Tool(
        name="messages_tag",
        title="Tag messages",
        description=(
            "Put the user's tags on messages (add) and take them off (remove), by the names the "
            "user gave them (any case); at least one, 10 at most together. Kept on the mail "
            "server: a keyword, or a label on Gmail; unsupported where the server keeps neither. "
            "Refs stay valid; the answer names each message's tags."
        ),
        group="mail_organize",
        arguments=MessagesTagArguments,
        hints=ORGANIZE_IDEMPOTENT,
        run=_messages_tag,
    ),
)
