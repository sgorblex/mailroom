"""Moving, trashing, archiving, reporting as spam and flagging messages: `src/mail/organize.ts`,
with the grouping, refusals and Junk training of `src/mcp/tools/organize.ts`, on the operations
of `selected`; and marking a whole folder read, up to the UIDNEXT the caller read.

Refs may come from several folders and accounts. Every one is parsed and its account checked
before anything is written; then each folder is one group, done in one mailbox session, and a
group that fails does not stop the others. Nothing is ever expunged but the messages a move
copied away, and a write is never retried.
"""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from mailroom_core.mail.audit import (
    AuditItem,
    AuditOutcome,
    Junk,
    Removal,
    audit_outcome,
    audit_result,
    message_item,
)
from mailroom_core.mail.errors import MailError, mail_error
from mailroom_core.mail.handled import check_handled, store_handled
from mailroom_core.mail.ref import MessageRef, check_fresh, format_ref, parse_ref
from mailroom_core.mail.selected import (
    CopiedNotRemovedError,
    abandon_read_back,
    check_movable,
    copy_uids,
    fetch_envelopes,
    fetched_handled,
    fetched_tags,
    label_items,
    move_target,
    move_uids,
    search_uids,
    special_folder_in,
    store_flags,
)
from mailroom_core.mail.tags import check_tags, resolve_tag, store_tags
from mailroom_core.render import clean_header

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from mailroom_core.mail.audit import AuditResult, Note
    from mailroom_core.mail.imap import Folder, FolderRole, MailboxContext, MailConnections
    from mailroom_core.mail.selected import Moved

MAX_REFS: Final = 50
MAX_TAGS: Final = 10
"""Tags one change puts on or takes off at most."""
_STORE_CHUNK: Final = 1000
_SEEN: Final = "\\Seen"
_FLAGGED: Final = "\\Flagged"


@dataclass(frozen=True, slots=True)
class FlagState:
    """A message's flags read back after a flag change; None when that read failed (the change
    stands)."""

    ref: str
    seen: bool | None
    flagged: bool | None
    handled: bool | None
    tags: tuple[str, ...] | None = ()
    """The keywords of the user's tags it holds; None when that read failed."""


@dataclass(frozen=True, slots=True)
class GroupResult:
    """What happened to the refs of one folder of one account."""

    account: int
    folder: str
    count: int = 0
    """Messages changed."""
    new_refs: tuple[str, ...] | None = None
    """A move's refs in the destination, in UID order; None when the server did not say where
    they landed (no COPYUID). Empty for a flag change, whose refs stay valid. Also set on a move
    that failed after copying them (`error` says so)."""
    junk: Junk | None = None
    flags: tuple[FlagState, ...] = ()
    """A flag change's flags afterwards."""
    error: MailError | None = None
    """None when the group succeeded."""
    destination: str | None = None
    """Where a move took them, or copied them before it failed; None for a flag change."""
    destination_account: int | None = None
    """On a move to another account, that account: `destination` and `new_refs` are its."""
    refused: tuple[tuple[int, MailError], ...] = ()
    """Messages refused on their own while the others went (`move_to_account`'s
    `refuse_each`): each UID with why."""
    trash: str | None = None
    """On a move to another account whose originals go to Trash, that Trash of `account`: where
    the moved ones went, at UIDs the server does not say."""

    @property
    def ok(self) -> bool:
        """Whether the group succeeded."""
        return self.error is None


@dataclass(frozen=True, slots=True)
class OrganizeResult:
    """The result of an organize call: one result per group, one audit item per message."""

    groups: tuple[GroupResult, ...]
    items: tuple[AuditItem, ...]
    """One per message acted on or refused, for the host's audit record."""

    @property
    def succeeded(self) -> int:
        """Groups that succeeded."""
        return sum(group.ok for group in self.groups)

    @property
    def failed(self) -> int:
        """Groups that failed."""
        return len(self.groups) - self.succeeded

    @property
    def outcome(self) -> AuditOutcome:
        """The call's audit outcome, from its items' results."""
        return audit_outcome(item.result for item in self.items)


@dataclass(frozen=True, slots=True)
class _Group:
    """Refs of one folder of one account: what one mailbox session acts on."""

    account: int
    folder: str
    refs: tuple[MessageRef, ...]


def move_messages(connections: MailConnections, refs: Sequence[str], folder: str) -> OrganizeResult:
    """Moves to `folder`, an existing selectable folder of each ref's account (INBOX in any
    case), never Drafts or Sent. Into Junk teaches the spam filter `spam`, out of Junk (except
    into Trash) `ham`. Out of Gmail's All Mail, which keeps every message, it only copies (adds
    the folder's label, the others staying), but into Trash or Spam."""
    groups = _groups(connections, refs)
    folders_of = _folder_lookup(connections)

    def act(group: _Group, note: Note) -> GroupResult:
        folders = folders_of(group.account)
        target = move_target(group.folder, folder, folders, account=group.account)
        if target.role not in ("trash", "junk") and _gmail_all_mail(connections, folders, group):
            junk = _junk(folders, group.folder, target)
            return _move(connections, group, target.path, junk, note, copy_only=True)
        return _move_to(connections, group, folders, target, note)

    return _each_group(groups, act)


def archive_messages(connections: MailConnections, refs: Sequence[str]) -> OrganizeResult:
    """Moves to each account's folder with role `archive`, as `move_messages` would. Out of
    Gmail's All Mail there is nothing to archive: refused (`invalid_argument`), nothing done."""
    return _move_to_role(connections, refs, "archive", "Archive")


def _gmail_all_mail(connections: MailConnections, folders: Sequence[Folder], group: _Group) -> bool:
    """Whether the group is in Gmail's All Mail (`\\All` on an `X-GM-EXT-1` server)."""
    source = next((f for f in folders if f.path == group.folder), None)
    return (
        source is not None
        and source.role == "all"
        and connections.capabilities(group.account).gmail
    )


def junk_messages(connections: MailConnections, refs: Sequence[str]) -> OrganizeResult:
    """Reports them as spam: moves to each account's folder with role `junk`, as `move_messages`
    would, which teaches the spam filter `spam`."""
    return _move_to_role(connections, refs, "junk", "Junk")


def _move_to_role(
    connections: MailConnections, refs: Sequence[str], role: FolderRole, name: str
) -> OrganizeResult:
    """Moves to each account's selectable folder with `role`; `unsupported` for an account's
    group when it has none."""
    groups = _groups(connections, refs)
    folders_of = _folder_lookup(connections)

    def act(group: _Group, note: Note) -> GroupResult:
        folders = folders_of(group.account)
        if role == "archive" and _gmail_all_mail(connections, folders, group):
            raise MailError(
                "invalid_argument",
                "They are in All Mail, which keeps every message: archiving changes nothing.",
            )
        found = special_folder_in(folders, role)
        if found is None or not found.selectable:
            raise MailError("unsupported", f"Account {group.account} has no {name} folder.")
        target = move_target(group.folder, found.path, folders, account=group.account)
        return _move_to(connections, group, folders, target, note)

    return _each_group(groups, act)


def trash_messages(
    connections: MailConnections, refs: Sequence[str], *, removed: Removal | None = None
) -> OrganizeResult:
    """Moves to each account's Trash; what is in Trash already stays, never deleted. `removed`
    tags the audit items, when this is how a draft is removed: `failed` on those it failed for."""
    groups = _groups(connections, refs)
    folders_of = _folder_lookup(connections)

    def act(group: _Group, note: Note) -> GroupResult:
        trash = special_folder_in(folders_of(group.account), "trash")
        if trash is None:
            raise MailError("unsupported", f"Account {group.account} has no Trash folder.")
        if trash.path == group.folder:
            raise MailError(
                "invalid_argument",
                "They are already in Trash; mailroom never deletes permanently.",
            )
        return _move(connections, group, trash.path, None, note, removed=removed)

    return _each_group(groups, act, removed=None if removed is None else "failed")


def set_flags(
    connections: MailConnections,
    refs: Sequence[str],
    *,
    seen: bool | None = None,
    flagged: bool | None = None,
    handled: bool | None = None,
) -> OrganizeResult:
    """Sets (True) or clears (False) \\Seen, \\Flagged and the Handled mark, as each
    account keeps it; None leaves that one as it is. Handled is `unsupported` where the server
    cannot keep it (`check_handled`), and where it is the star it cannot be set while `flagged` is
    cleared, or the reverse (`invalid_argument`). Refs stay valid."""
    if seen is None and flagged is None and handled is None:
        raise MailError("invalid_argument", "Give `seen`, `flagged`, `handled` or several.")
    groups = _groups(connections, refs)

    def act(group: _Group, note: Note) -> GroupResult:
        return _flag_group(connections, group, note, seen=seen, flagged=flagged, handled=handled)

    return _each_group(groups, act)


def _flag_group(
    connections: MailConnections,
    group: _Group,
    note: Note,
    *,
    seen: bool | None,
    flagged: bool | None,
    handled: bool | None,
) -> GroupResult:
    """Sets and clears the flags asked for on the group's messages in one session, notes each
    one, and reads their flags back."""
    wanted = ((_SEEN, seen), (_FLAGGED, flagged))
    add = [flag for flag, change in wanted if change is True]
    remove = [flag for flag, change in wanted if change is False]

    def run(context: MailboxContext) -> GroupResult:
        for ref in group.refs:
            check_fresh(ref, context.uid_validity)
        envelopes = _envelopes(context, group)
        uids = sorted(envelopes)

        def note_all(result: AuditResult) -> None:
            for uid in uids:
                note(
                    message_item(
                        group.account,
                        group.folder,
                        uid,
                        envelopes[uid],
                        result,
                        seen=seen,
                        flagged=flagged,
                        handled=handled,
                    )
                )

        try:
            if handled is not None:
                check_handled(context)
                if context.handled.kind == "star" and flagged not in (None, handled):
                    raise MailError(
                        "invalid_argument",
                        "This account keeps Handled as the star: both must be set or cleared.",
                    )
            store_flags(context, uids, add=add, remove=remove)
            if handled is not None:
                store_handled(context, uids, marked=handled)
        except Exception as error:
            mapped = mail_error(error, group.account)
            note_all(mapped.code)
            raise mapped from None
        note_all("ok")

        return GroupResult(
            group.account,
            group.folder,
            count=len(uids),
            new_refs=(),
            flags=_read_back(context, group, uids),
        )

    return connections.with_mailbox(group.account, group.folder, False, run)


def set_tags(
    connections: MailConnections,
    refs: Sequence[str],
    *,
    add: Sequence[str] = (),
    remove: Sequence[str] = (),
) -> OrganizeResult:
    """Puts the user's tags kept as the keywords of `add` on the messages and takes those of
    `remove` off, as each account keeps them (`store_tags`); `unsupported` where the server
    cannot keep tags. At least one and at most `MAX_TAGS` keywords, none in both
    (`invalid_argument`); on Gmail one that is none of the user's tags is refused too. Refs stay
    valid; each message's tags are read back."""
    check_tag_change(add, remove)
    groups = _groups(connections, refs)

    def act(group: _Group, note: Note) -> GroupResult:
        return _tag_group(connections, group, note, add=add, remove=remove)

    return _each_group(groups, act)


def check_tag_change(add: Sequence[str], remove: Sequence[str]) -> None:
    """`invalid_argument` unless `add` and `remove` name 1 to `MAX_TAGS` keywords, none twice
    nor in both (any case)."""
    lowered = [keyword.lower() for keyword in (*add, *remove)]
    if not 1 <= len(lowered) <= MAX_TAGS:
        raise MailError("invalid_argument", f"Give between 1 and {MAX_TAGS} tags.")
    if len(set(lowered)) < len(lowered):
        raise MailError("invalid_argument", "Each tag is added or removed once.")


def _tag_group(
    connections: MailConnections,
    group: _Group,
    note: Note,
    *,
    add: Sequence[str],
    remove: Sequence[str],
) -> GroupResult:
    """Puts and takes off the tags asked for on the group's messages in one session, notes each
    one, and reads their flags and tags back."""

    def run(context: MailboxContext) -> GroupResult:
        for ref in group.refs:
            check_fresh(ref, context.uid_validity)
        envelopes = _envelopes(context, group)
        uids = sorted(envelopes)

        def note_all(result: AuditResult) -> None:
            for uid in uids:
                note(
                    message_item(
                        group.account,
                        group.folder,
                        uid,
                        envelopes[uid],
                        result,
                        tags_added=tuple(add) or None,
                        tags_removed=tuple(remove) or None,
                    )
                )

        try:
            check_tags(context)
            adding = [resolve_tag(context, keyword) for keyword in add]
            removing = [resolve_tag(context, keyword) for keyword in remove]
            store_tags(context, uids, add=adding, remove=removing)
        except Exception as error:
            mapped = mail_error(error, group.account)
            note_all(mapped.code)
            raise mapped from None
        note_all("ok")
        return GroupResult(
            group.account,
            group.folder,
            count=len(uids),
            new_refs=(),
            flags=_read_back(context, group, uids),
        )

    return connections.with_mailbox(group.account, group.folder, False, run)


def _read_back(
    context: MailboxContext, group: _Group, uids: Sequence[int]
) -> tuple[FlagState, ...]:
    """The flags, Handled and tags of `uids` after a change; each None when that read failed
    (the change stands)."""

    def ref_of(uid: int) -> str:
        return format_ref(MessageRef(group.account, group.folder, context.uid_validity, uid))

    try:
        after = context.client.fetch(list(uids), ["FLAGS", *label_items(context)])
        states = []
        for uid in uids:
            if uid not in after:
                continue
            flags = {bytes(flag).lower() for flag in after[uid].get(b"FLAGS", ())}
            states.append(
                FlagState(
                    ref_of(uid),
                    _SEEN.lower().encode() in flags,
                    _FLAGGED.lower().encode() in flags,
                    fetched_handled(context, after[uid]),
                    fetched_tags(context, after[uid]),
                )
            )
        return tuple(states)
    except Exception as error:
        abandon_read_back(context, error)  # logged; the change stands
        return tuple(FlagState(ref_of(uid), None, None, None, None) for uid in uids)


def mark_folder_read(
    connections: MailConnections,
    account: int,
    folder: str,
    *,
    uid_validity: int,
    uid_next: int,
    note: Note,
) -> int:
    """Sets \\Seen on every unread message of `folder` below `uid_next`, the UIDNEXT the caller
    read under `uid_validity` (a folder's listing): mail that arrived since stays unread.
    `stale_reference` when the folder's UIDVALIDITY is no longer `uid_validity`. Returns how many
    it marked; notes one audit item for the folder, with that count as `messages`, refused ones
    included."""
    marked = 0
    try:
        if not all(_is_uid(value) for value in (uid_validity, uid_next)):
            raise MailError(
                "invalid_argument", "UIDVALIDITY and UIDNEXT are whole numbers, 1 or more."
            )

        def run(context: MailboxContext) -> None:
            nonlocal marked
            if context.uid_validity != uid_validity:
                raise MailError("stale_reference")
            if uid_next == 1:
                return
            uids = sorted(search_uids(context, ["UNSEEN", "UID", f"1:{uid_next - 1}"]))
            for start in range(0, len(uids), _STORE_CHUNK):
                chunk = uids[start : start + _STORE_CHUNK]
                store_flags(context, chunk, add=[_SEEN])
                marked += len(chunk)

        connections.with_mailbox(account, folder, False, run)
    except Exception as error:
        note(AuditItem(account=account, folder=folder, messages=marked, result=audit_result(error)))
        raise
    note(AuditItem(account=account, folder=folder, messages=marked, result="ok"))
    return marked


def _is_uid(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 2**32


def _groups(connections: MailConnections, texts: Sequence[str]) -> list[_Group]:
    """Every ref parsed and its account checked, before anything is written: one malformed ref,
    or one for an account these connections do not serve, refuses the whole call."""
    if not 1 <= len(texts) <= MAX_REFS:
        raise MailError("invalid_argument", f"Give between 1 and {MAX_REFS} message refs.")
    by_folder: dict[tuple[int, str], list[MessageRef]] = {}
    for text in texts:
        ref = parse_ref(text)
        if not connections.serves(ref.account):
            raise MailError("invalid_argument", f"Unknown account {ref.account}.")
        by_folder.setdefault((ref.account, ref.folder), []).append(ref)
    return [_Group(account, folder, tuple(refs)) for (account, folder), refs in by_folder.items()]


def _each_group(
    groups: Sequence[_Group],
    act: Callable[[_Group, Note], GroupResult],
    *,
    removed: Removal | None = None,
) -> OrganizeResult:
    """`act` per group; a group that fails is noted as failed for every ref it had not noted, with
    `removed` as its tag."""
    items: list[AuditItem] = []
    results: list[GroupResult] = []
    for group in groups:
        noted = len(items)
        try:
            results.append(act(group, items.append))
        except _CopiedGroupError as error:
            results.append(error.result)
        except MailError as error:
            if len(items) == noted:
                items.extend(
                    AuditItem(
                        account=group.account,
                        folder=group.folder,
                        uid=ref.uid,
                        removed=removed,
                        result=error.code,
                    )
                    for ref in group.refs
                )
            results.append(GroupResult(group.account, group.folder, error=error))
    return OrganizeResult(tuple(results), tuple(items))


class _CopiedGroupError(MailError):
    """A move without MOVE that copied the messages but could not remove them from the source:
    the group failed, and `result` says where the copies are. Its items are noted already."""

    def __init__(self, error: MailError, result: GroupResult) -> None:
        super().__init__(error.code, error.detail)
        self.result = result


def _folder_lookup(connections: MailConnections) -> Callable[[int], list[Folder]]:
    """The account's folders, listed once per account per call."""
    cache: dict[int, list[Folder]] = {}

    def lookup(account: int) -> list[Folder]:
        if account not in cache:
            cache[account] = connections.folders(account)
        return cache[account]

    return lookup


def _move_to(
    connections: MailConnections,
    group: _Group,
    folders: Sequence[Folder],
    target: Folder,
    note: Note,
) -> GroupResult:
    """A move's Junk training, then the move; `move_target` refused what it had to."""
    return _move(connections, group, target.path, _junk(folders, group.folder, target), note)


def _junk(folders: Sequence[Folder], source: str, target: Folder) -> Junk | None:
    """What a move from `source` to `target` teaches the spam filter: Mailu's imapsieve learns
    spam on the way into Junk and ham on the way out, except into Trash."""
    found = next((f for f in folders if f.path == source), None)
    if target.role == "junk":
        return "spam"
    if found is not None and found.role == "junk" and target.role != "trash":
        return "ham"
    return None


def _move(
    connections: MailConnections,
    group: _Group,
    destination: str,
    junk: Junk | None,
    note: Note,
    *,
    removed: Removal | None = None,
    copy_only: bool = False,
) -> GroupResult:
    """Moves the group's messages to `destination` with `move_uids` and notes each one. When
    the copy succeeded and the removal did not, the group fails with the copies' refs and an
    error saying not to repeat the move. `copy_only`: copies them (`copy_uids`), noted as
    `copied`, as they stay where they are."""

    def run(context: MailboxContext) -> GroupResult:
        for ref in group.refs:
            check_fresh(ref, context.uid_validity)
        if not copy_only:
            check_movable(context)
        envelopes = _envelopes(context, group)
        uids = sorted(envelopes)

        def note_all(result: AuditResult, *, copied: bool | None = None) -> None:
            for uid in uids:
                note(
                    message_item(
                        group.account,
                        group.folder,
                        uid,
                        envelopes[uid],
                        result,
                        destination=destination,
                        junk=junk,
                        copied=copied,
                        removed=removed if removed is None or result == "ok" else "failed",
                    )
                )

        def refs_of(moved: Moved) -> tuple[str, ...] | None:
            validity = moved.uid_validity
            if validity is None:
                return None
            return tuple(
                format_ref(MessageRef(group.account, destination, validity, moved.new_uids[uid]))
                for uid in uids
                if uid in moved.new_uids
            )

        try:
            moved = (copy_uids if copy_only else move_uids)(context, uids, destination)
        except CopiedNotRemovedError as failure:
            # The copies exist: a failure, but one that must not be repeated.
            note_all(failure.code, copied=True)
            new_refs = refs_of(failure.moved)
            # The refs are core's own text, so the error carries them: a host that raises a
            # lone folder's error still shows where the copies are.
            detail = failure.detail or ""
            failed = MailError(
                failure.code, f"{detail} New refs: {', '.join(new_refs)}" if new_refs else detail
            )
            raise _CopiedGroupError(
                failed,
                GroupResult(
                    group.account,
                    group.folder,
                    new_refs=new_refs,
                    junk=junk,
                    error=failed,
                    destination=destination,
                ),
            ) from None
        except Exception as error:
            mapped = mail_error(error, group.account)
            note_all(mapped.code)
            raise mapped from None
        note_all("ok", copied=True if copy_only else None)
        return GroupResult(
            group.account,
            group.folder,
            count=len(uids),
            new_refs=refs_of(moved),
            junk=junk,
            destination=destination,
        )

    return connections.with_mailbox(group.account, group.folder, False, run)


def _envelopes(context: MailboxContext, group: _Group) -> dict[int, object]:
    """The ENVELOPE of each of the group's messages, all of which must still be in the selected
    folder."""
    found = fetch_envelopes(context, (ref.uid for ref in group.refs))
    missing = sum(1 for ref in group.refs if ref.uid not in found)
    if missing > 0:
        raise MailError(
            "not_found",
            f"{missing} of these messages are no longer in {clean_header(group.folder, 200)}; "
            "search again.",
        )
    return dict(found)
