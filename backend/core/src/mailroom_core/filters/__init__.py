"""The filter engine: rules (a criterion and an action) that sort mail on an IMAP server.

Rules are built in Python or loaded from their data form (`load_filter`, `json_schema`), run on a
folder (`Folder.run`, `run_rules`) or on new mail through IDLE (`monitor`), and report what they
matched and did (`FolderReport`). They run on mailroom-core's connections
(`mailroom_core.mail.MailConnections`): searches, fetches, moves and flags are `mail`'s. It was
imap-thingy, a library of its own, until it joined mailroom-core.
"""

from mailroom_core.filters.account import Account, Folder, SkipUids
from mailroom_core.filters.actions.action import Action
from mailroom_core.filters.actions.delete import Delete
from mailroom_core.filters.actions.flags import (
    MarkAsAnswered,
    MarkAsRead,
    MarkAsUnanswered,
    MarkAsUnread,
    MarkHandled,
    MarkToSort,
    Star,
    UnmarkHandled,
    UnmarkToSort,
    Unstar,
)
from mailroom_core.filters.actions.move import Junk, MoveTo, Trash
from mailroom_core.filters.actions.noop import NoOp
from mailroom_core.filters.actions.tags import AddTag, RemoveTag
from mailroom_core.filters.actions.transfer import AccountResolver, AccountTarget, MoveToAccount
from mailroom_core.filters.criteria.address import (
    BccContains,
    BccIs,
    BccMatches,
    CcContains,
    CcIs,
    CcMatches,
    FromContains,
    FromDomain,
    FromIs,
    FromIsAny,
    FromMatches,
    FromMatchesName,
    ToContains,
    ToIs,
    ToMatches,
)
from mailroom_core.filters.criteria.body import BodyContains, BodyMatches
from mailroom_core.filters.criteria.criterion import Anything, Criterion
from mailroom_core.filters.criteria.date import OlderThan, OlderThanAge, OlderThanDays
from mailroom_core.filters.criteria.flags import (
    HasFlag,
    IsAnswered,
    IsHandled,
    IsNotHandled,
    IsNotToSort,
    IsRead,
    IsStarred,
    IsToSort,
    IsUnanswered,
    IsUnread,
    IsUnstarred,
    LacksFlag,
)
from mailroom_core.filters.criteria.lists import ListIs
from mailroom_core.filters.criteria.subject import SubjectContains, SubjectIs, SubjectMatches
from mailroom_core.filters.criteria.tags import HasTag, LacksTag
from mailroom_core.filters.criteria.thread import InThread, ThreadMembers, ThreadResolver
from mailroom_core.filters.filter import Filter, If
from mailroom_core.filters.flags import Flag
from mailroom_core.filters.message import Message
from mailroom_core.filters.path import Path
from mailroom_core.filters.pattern import (
    DEFAULT_MATCH_TIMEOUT,
    MatchTimeoutError,
    get_match_timeout,
    set_match_timeout,
)
from mailroom_core.filters.query import All, IMAPQuery, Q
from mailroom_core.filters.report import (
    FilterReport,
    FolderReport,
    MessageSummary,
    TransferredMessage,
    TransferReport,
)
from mailroom_core.filters.runner import (
    Marker,
    Rules,
    RunRulesError,
    marked_only,
    monitor,
    run_rules,
)
from mailroom_core.filters.selected import Landed, Selected
from mailroom_core.filters.spec import (
    NotSerializableError,
    SpecError,
    SpecNode,
    json_schema,
    load_action,
    load_criterion,
    load_filter,
)

__all__ = [
    "DEFAULT_MATCH_TIMEOUT",
    "Account",
    "AccountResolver",
    "AccountTarget",
    "Action",
    "AddTag",
    "All",
    "Anything",
    "BccContains",
    "BccIs",
    "BccMatches",
    "BodyContains",
    "BodyMatches",
    "CcContains",
    "CcIs",
    "CcMatches",
    "Criterion",
    "Delete",
    "Filter",
    "FilterReport",
    "Flag",
    "Folder",
    "FolderReport",
    "FromContains",
    "FromDomain",
    "FromIs",
    "FromIsAny",
    "FromMatches",
    "FromMatchesName",
    "HasFlag",
    "HasTag",
    "IMAPQuery",
    "If",
    "InThread",
    "IsAnswered",
    "IsHandled",
    "IsNotHandled",
    "IsNotToSort",
    "IsRead",
    "IsStarred",
    "IsToSort",
    "IsUnanswered",
    "IsUnread",
    "IsUnstarred",
    "Junk",
    "LacksFlag",
    "LacksTag",
    "Landed",
    "ListIs",
    "MarkAsAnswered",
    "MarkAsRead",
    "MarkAsUnanswered",
    "MarkAsUnread",
    "MarkHandled",
    "MarkToSort",
    "Marker",
    "MatchTimeoutError",
    "Message",
    "MessageSummary",
    "MoveTo",
    "MoveToAccount",
    "NoOp",
    "NotSerializableError",
    "OlderThan",
    "OlderThanAge",
    "OlderThanDays",
    "Path",
    "Q",
    "RemoveTag",
    "Rules",
    "RunRulesError",
    "Selected",
    "SkipUids",
    "SpecError",
    "SpecNode",
    "Star",
    "SubjectContains",
    "SubjectIs",
    "SubjectMatches",
    "ThreadMembers",
    "ThreadResolver",
    "ToContains",
    "ToIs",
    "ToMatches",
    "TransferReport",
    "TransferredMessage",
    "Trash",
    "UnmarkHandled",
    "UnmarkToSort",
    "Unstar",
    "get_match_timeout",
    "json_schema",
    "load_action",
    "load_criterion",
    "load_filter",
    "marked_only",
    "monitor",
    "run_rules",
    "set_match_timeout",
]
