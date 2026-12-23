"""The signatures of the user's identities (``mailroom.mail.signatures``), for the tools that write
mail: ``mail_draft`` and ``mail_send`` sign a message with one by its name."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from mailroom.accounts import service
from mailroom.mail import signatures
from mailroom.mcp.tool import READ, Arguments, JsonObject, Tool
from mailroom.mcp.tools.mail_read import named_account
from mailroom.mcp.tools.outgoing import AccountId  # noqa: TC001 -- Pydantic reads it at runtime

if TYPE_CHECKING:
    from mailroom.mcp.tool import ToolCall


class SignaturesListArguments(Arguments):
    account_id: AccountId | None = None


async def _signatures_list(args: SignaturesListArguments, call: ToolCall) -> JsonObject:
    account_id = await named_account(args.account_id, call)
    account = await call.thread(lambda: service.require_account(call.ctx, call.user_id, account_id))
    listed = await call.db(lambda db: signatures.kept_signatures(db, call.user_id, account))
    return {
        "account_id": account_id,
        "identities": [
            {
                "address": address,
                "signatures": [
                    {"name": each.name, "default": each.default, "text": each.signature.text}
                    for each in kept
                ],
            }
            for address, kept in listed
        ],
    }


SIGNATURE_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="signatures_list",
        title="List signatures",
        description=(
            "The signatures the user wrote for each identity of an account: name, text and which "
            "is the default. A message written with the draft and send tools gets the default one "
            "of the identity it goes from by itself; `signature` there names another, and "
            "`include_signature` false leaves it out. Never write a signature into the message "
            "as well."
        ),
        group="mail_draft",
        also_in=("mail_send",),
        arguments=SignaturesListArguments,
        hints=READ,
        run=_signatures_list,
    ),
)
