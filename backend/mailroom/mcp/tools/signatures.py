"""The signatures of the user's identities (``mailroom.mail.signatures``), for the tools that write
mail: ``mail_draft`` and ``mail_send`` sign a message with one by its name. ``mail_signatures``, a
group of its own, writes them: a changed signature goes out on the user's later messages too. One
created is never the default, so that starting to use it is ``signature_update``, which clients ask
about. There is no tool to delete one: the user does, in their *Settings*."""

from __future__ import annotations

from typing import TYPE_CHECKING, Annotated, Any, Final, Self

from pydantic import Field, StrictBool, StringConstraints, model_validator

from mailroom.accounts import service
from mailroom.mail import signatures
from mailroom.mcp.tool import READ, Arguments, Hints, JsonObject, Tool
from mailroom.mcp.tools.mail_read import named_account
from mailroom.mcp.tools.outgoing import AccountId  # noqa: TC001 -- Pydantic reads it at runtime
from mailroom_core.config import MAX_SAFE_INTEGER

if TYPE_CHECKING:
    from mailroom.mcp.tool import ToolCall
    from mailroom_core.config import AccountConfig

NewName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=signatures.MAX_SIGNATURE_NAME,
        pattern=signatures.SIGNATURE_NAME_PATTERN,
    ),
    Field(description="What the user picks it by; no two of an identity's, whatever the case."),
]
SignatureHtml = Annotated[
    str,
    Field(
        max_length=signatures.MAX_SIGNATURE_INPUT,
        description=(
            "The signature as HTML, without a delimiter line: its text is made from it. It is "
            "sanitised as a message is; the answer gives it as kept. An image, such as a small "
            "logo, goes in it as a data: URL (PNG, JPEG, GIF or WebP, 100 KB together); one linked "
            "from the web is dropped. A cid:image-1 in the HTML of a signature stands for an image "
            "it has: leave it there to keep the image."
        ),
    ),
]


class SignaturesListArguments(Arguments):
    account_id: AccountId | None = None
    html: StrictBool = Field(default=False, description="Add each one's HTML.")


class SignatureCreateArguments(Arguments):
    account_id: AccountId | None = None
    address: str = Field(
        min_length=1,
        max_length=320,
        description="The identity's address (accounts_list gives them).",
    )
    name: NewName
    html: SignatureHtml


class SignatureUpdateArguments(Arguments):
    account_id: AccountId | None = None
    id: int = Field(ge=1, le=MAX_SAFE_INTEGER, description="Its id, from signatures_list.")
    name: NewName | None = None
    html: SignatureHtml | None = None
    default: StrictBool | None = Field(
        default=None,
        description=(
            "True makes it the one its identity's messages start with, in place of any other; "
            "false leaves the identity without a default, if this was it."
        ),
    )

    @model_validator(mode="after")
    def _some(self) -> Self:
        if self.name is None and self.html is None and self.default is None:
            raise ValueError("Give a name, html or default to change.")
        return self


def _shown(kept: signatures.KeptSignature, *, html: bool) -> JsonObject:
    shown: JsonObject = {
        "id": kept.id,
        "name": kept.name,
        "default": kept.default,
        "text": kept.signature.text,
    }
    if html:
        shown["html"] = signatures.images_named(kept.signature.html)
    return shown


async def _account(account_id: int | None, call: ToolCall) -> AccountConfig:
    """The account named, or the only one, within the app's reach."""
    named = await named_account(account_id, call)
    return await call.thread(lambda: service.require_account(call.ctx, call.user_id, named))


async def _signatures_list(args: SignaturesListArguments, call: ToolCall) -> JsonObject:
    account = await _account(args.account_id, call)
    listed = await call.db(lambda db: signatures.kept_signatures(db, call.user_id, account))
    return {
        "account_id": account.id,
        "identities": [
            {"address": address, "signatures": [_shown(each, html=args.html) for each in kept]}
            for address, kept in listed
        ],
    }


async def _signature_create(args: SignatureCreateArguments, call: ToolCall) -> JsonObject:
    account = await _account(args.account_id, call)
    signatures.check_identity(account, args.address)
    added = await call.db(
        lambda db: signatures.add_signature(
            db,
            call.user_id,
            account.id,
            args.address,
            name=args.name,
            html=args.html,
            default=False,
            via="mcp",
        )
    )
    return {"account_id": account.id, "signature": _shown(added, html=True)}


async def _signature_update(args: SignatureUpdateArguments, call: ToolCall) -> JsonObject:
    account = await _account(args.account_id, call)
    changed = await call.db(
        lambda db: signatures.change_signature(
            db,
            call.user_id,
            account.id,
            args.id,
            name=args.name,
            html=args.html,
            default=args.default,
            via="mcp",
        )
    )
    return {"account_id": account.id, "signature": _shown(changed, html=True)}


SIGNATURE_TOOLS: Final[tuple[Tool[Any], ...]] = (
    Tool(
        name="signatures_list",
        title="List signatures",
        description=(
            "The signatures the user wrote for each identity of an account: id, name, text and "
            "which is the default. A message written with the draft and send tools gets the "
            "default one of the identity it goes from by itself; `signature` there names "
            "another, and `include_signature` false leaves it out. Never write a signature into "
            "the message as well."
        ),
        group="mail_draft",
        also_in=("mail_send", "mail_signatures"),
        arguments=SignaturesListArguments,
        hints=READ,
        run=_signatures_list,
    ),
    Tool(
        name="signature_create",
        title="Create a signature",
        description=(
            "Add a signature to one of the account's identities, only when the user asks. Show "
            "them its text first. It is not the default one: signature_update makes it so, and "
            "until then it is used only when picked. At most 20 an identity."
        ),
        group="mail_signatures",
        arguments=SignatureCreateArguments,
        hints=Hints(),
        run=_signature_create,
    ),
    Tool(
        name="signature_update",
        title="Change a signature",
        description=(
            "Change a signature's name or HTML, or make it its identity's default, only when the "
            "user asks: what is given replaces the old for good, the rest is kept. The user's "
            "own later messages carry it too, so show them the new text first."
        ),
        group="mail_signatures",
        arguments=SignatureUpdateArguments,
        hints=Hints(destructive=True, idempotent=True),
        run=_signature_update,
    ),
)
