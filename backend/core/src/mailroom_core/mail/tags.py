"""Tags: the user's own labels on messages, each kept as an IMAP keyword or, on Gmail, a label
(docs/requirements/tags.md). The host keeps the list and hands it to the connections
(`MailConnections(tags=...)`); everything here that reads or sets a tag resolves it through the
session (`MailboxContext.tags`), by its keyword."""

import imaplib
import re
import secrets
import string
import unicodedata
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from imapclient.imap_utf7 import encode as encode_utf7

from mailroom_core.mail.errors import MailError
from mailroom_core.mail.handled import KEYWORD_ATOM, TAKEN_KEYWORDS

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable, Mapping, Sequence

    from imapclient import IMAPClient

    from mailroom_core.mail.imap import MailboxContext

MAX_TAG_NAME: Final = 40
MAX_KEYWORD: Final = 64
GENERATED_PREFIX: Final = "$MailroomTag-"
"""What a keyword made when the name gives none starts with."""

_SPACES: Final = re.compile(r"\s+")
_PLAIN: Final = re.compile(r"[a-z0-9_.\-]+")
"""What a keyword made from a name may hold: Thunderbird's own, in ASCII."""
_FORBIDDEN: Final = frozenset('/*%"\\')
_GMAIL_OWN: Final = ("[gmail]", "[google mail]", "category_")
_ALPHABET: Final = string.ascii_lowercase + string.digits
_GMAIL_SYSTEM: Final = frozenset(
    {
        "all mail",
        "bin",
        "chat",
        "chats",
        "draft",
        "drafts",
        "important",
        "inbox",
        "outbox",
        "scheduled",
        "sent",
        "sent mail",
        "snoozed",
        "spam",
        "starred",
        "trash",
        "unread",
    }
)
"""Gmail's own labels, in lower case: no tag is named as one, nor as a category (`category_…`)."""


@dataclass(frozen=True, slots=True)
class Tag:
    """One of the user's tags as the server keeps it: `keyword` off Gmail, `label` on Gmail.
    Neither changes once the tag is made. `name` is the host's, what a search names it by."""

    keyword: str
    label: str
    name: str = ""


@dataclass(frozen=True, slots=True)
class TagKey:
    """Holding the tag kept as `keyword`, or not, as SEARCH criteria hold it: written in the
    account's own way when sent (`search_uids`). `by_name`: `keyword` is the tag's name instead
    (a search's `tag:`), any case; a name that is none of the user's tags matches nothing."""

    keyword: str
    held: bool = True
    by_name: bool = False


def check_tag_name(name: str) -> str:
    """`name` trimmed, as a tag may be named; `invalid_argument` when it cannot be one (it must
    also be a Gmail label, which a `/` would nest)."""
    trimmed = name.strip()
    if (
        not 1 <= len(trimmed) <= MAX_TAG_NAME
        or any(unicodedata.category(char).startswith("C") for char in trimmed)
        or any(char in _FORBIDDEN for char in trimmed)
    ):
        raise MailError(
            "invalid_argument",
            'A tag is named in 1 to 40 characters, without control characters, /, *, %, " or a '
            "backslash.",
        )
    lowered = trimmed.lower()
    if lowered in _GMAIL_SYSTEM or lowered.startswith(_GMAIL_OWN):
        raise MailError("invalid_argument", f"{trimmed} is one of Gmail's own labels.")
    return trimmed


def tag_keyword(name: str, taken: Collection[str] = ()) -> str:
    """The keyword a tag named `name` is kept as: the name as Thunderbird makes its own keys
    (lower case, spaces as `_`) when that is a plain ASCII atom, else, or when it means something
    else or is one of `taken` (any case), `$MailroomTag-` and 8 random letters and digits."""
    used = {keyword.lower() for keyword in taken} | TAKEN_KEYWORDS
    made = _SPACES.sub("_", name.strip().lower())
    if len(made) <= MAX_KEYWORD and _PLAIN.fullmatch(made) and made not in used:
        return made
    while True:
        generated = GENERATED_PREFIX + "".join(secrets.choice(_ALPHABET) for _ in range(8))
        if generated.lower() not in used:
            return generated


def holds_tag(
    tag: Tag,
    flags: Iterable[str],
    labels: Iterable[str] = (),
    *,
    gmail: bool = False,
    folder: str = "",
) -> bool:
    """Whether a message holds `tag`: off Gmail when its `flags` (keywords included) hold the
    keyword, on Gmail when its `labels` hold the label, both ignoring case. Gmail leaves the
    selected folder's own label out of a message's labels: `folder` is it."""
    if not gmail:
        keyword = tag.keyword.lower()
        return any(flag.lower() == keyword for flag in flags)
    label = tag.label.casefold()
    return folder.casefold() == label or any(each.casefold() == label for each in labels)


def tag_criteria(key: TagKey, tags: Mapping[str, Tag], *, gmail: bool, folder: str) -> list[object]:
    """`key` as SEARCH keys in `folder`, `tags` being the user's by keyword in lower case: the
    keyword off Gmail, the label on Gmail. A keyword that is none of the user's tags is still the
    keyword off Gmail; on Gmail, which keeps it as no label of ours, nothing holds it, nor
    anywhere a tag by a name that is none of theirs."""
    on = key.held
    if key.by_name:
        wanted = key.keyword.casefold()
        tag = next((t for t in tags.values() if t.name.casefold() == wanted), None)
        if tag is None:
            return ["NOT", "ALL"] if on else ["ALL"]
    else:
        tag = tags.get(key.keyword.lower())
    if not gmail:
        keyword = key.keyword if tag is None else tag.keyword
        return ["KEYWORD" if on else "UNKEYWORD", keyword]
    if tag is None or folder.casefold() == tag.label.casefold():
        return ["ALL"] if on == (tag is not None) else ["NOT", "ALL"]
    label = encode_utf7(tag.label).decode("ascii")
    return [*([] if on else ["NOT"]), "X-GM-LABELS", label]


def check_tags(context: MailboxContext) -> None:
    """`unsupported` where the session's server can keep no tag: no keywords, and not Gmail."""
    if not context.gmail and not context.keywords:
        raise no_tags()


def no_tags() -> MailError:
    """The refusal to tag where the server can keep no tag."""
    return MailError(
        "unsupported", "This mail server keeps no keywords in this folder, so it cannot keep tags."
    )


def resolve_tag(context: MailboxContext, keyword: str) -> Tag:
    """The user's tag kept as `keyword` (any case), else the keyword itself; `invalid_argument`
    on Gmail, which could not keep it, and for one that is no keyword (not an atom, a system flag
    or one that means something else, `TAKEN_KEYWORDS`), which nothing may set."""
    found = context.tags.get(keyword.lower())
    if found is not None:
        return found
    if context.gmail:
        raise MailError("invalid_argument", "That tag is not one of the user's tags.")
    usable = (
        len(keyword) <= MAX_KEYWORD
        and KEYWORD_ATOM.fullmatch(keyword) is not None
        and keyword.lower() not in TAKEN_KEYWORDS
    )
    if not usable:
        raise MailError("invalid_argument", "That is not a keyword a tag can be kept as.")
    return Tag(keyword, keyword)


def store_tags(
    context: MailboxContext,
    uids: Sequence[int],
    *,
    add: Sequence[Tag] = (),
    remove: Sequence[Tag] = (),
) -> None:
    """Puts the tags of `add` on `uids` and takes those of `remove` off, as the account keeps
    them; `unsupported` (`check_tags`) where it cannot. A label is created when it is not there
    yet. Silent: nothing is read back."""
    check_tags(context)
    if not uids or not (add or remove):
        return
    client, wanted = context.client, list(uids)
    if context.gmail:
        if remove:
            client.remove_gmail_labels(wanted, [tag.label for tag in remove], silent=True)
        if add:
            for tag in add:
                if not client.list_folders("", tag.label):
                    _create_label(client, tag.label)
            client.add_gmail_labels(wanted, [tag.label for tag in add], silent=True)
        return
    if remove:
        client.remove_flags(wanted, [tag.keyword.encode("ascii") for tag in remove], silent=True)
    if add:
        client.add_flags(wanted, [tag.keyword.encode("ascii") for tag in add], silent=True)


def _create_label(client: IMAPClient, label: str) -> None:
    """Creates `label`; one there already in another case (LIST told of none: Gmail compares
    labels ignoring case) is the tag's label too."""
    try:
        client.create_folder(label)
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error as error:
        if "[ALREADYEXISTS]" not in str(error):
            raise


def named_tags(keywords: Sequence[str], tag_names: Mapping[str, str] | None) -> tuple[str, ...]:
    """The names `tag_names` (keyword in lower case → name) gives `keywords`, in their order; a
    keyword it does not name is left out."""
    if not tag_names:
        return ()
    return tuple(name for keyword in keywords if (name := tag_names.get(keyword.lower())))
