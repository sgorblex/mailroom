"""ORM models: import every model module here so ``Base.metadata`` sees it (autogenerate)."""

# The authorization server keeps its models in its own package. A plain import: its module may be
# the one importing this package, still half-initialised.
import mailroom.oauth.models  # noqa: F401
from mailroom.models.account import AccountFilterSettings, AccountHandled, AccountSignInState
from mailroom.models.api_token import ApiToken
from mailroom.models.audit import AuditRecord
from mailroom.models.base import Base
from mailroom.models.filters import (
    Filter,
    FilterMatchDay,
    FilterRun,
    MutedThread,
    OwnChange,
    RuleFolderStatus,
    RuleSet,
    RuleSetFolder,
    TransferLedger,
)
from mailroom.models.instance import InstanceSetting
from mailroom.models.mail_index import MailIndexFolder, MailIndexMessage, MailViewInterest
from mailroom.models.notifications import MailNotificationFolders
from mailroom.models.push import PushCandidate, PushKey, PushSubscription
from mailroom.models.quick_views import QuickView, QuickViewPlace
from mailroom.models.receipts import ReceiptAnswered, ReceiptReturned
from mailroom.models.remote_content import RemoteContentSender
from mailroom.models.remote_image import RemoteImageCopy
from mailroom.models.saved_texts import SavedText
from mailroom.models.sender_view import SenderViewPreference
from mailroom.models.sends import ScheduledSend
from mailroom.models.signatures import IdentitySignature
from mailroom.models.snoozes import Snooze
from mailroom.models.sso import BlockedSignIn, ExternalIdentity, Intent, SsoLoginState
from mailroom.models.suggestions import FilterSuggestion, SuggestionDismissal, TriageSignal
from mailroom.models.tags import Tag
from mailroom.models.user import User, UserSession
from mailroom.models.vacation import Vacation, VacationReplied
from mailroom.models.views import SavedView

__all__ = [
    "AccountFilterSettings",
    "AccountHandled",
    "AccountSignInState",
    "ApiToken",
    "AuditRecord",
    "Base",
    "BlockedSignIn",
    "ExternalIdentity",
    "Filter",
    "FilterMatchDay",
    "FilterRun",
    "FilterSuggestion",
    "IdentitySignature",
    "InstanceSetting",
    "Intent",
    "MailIndexFolder",
    "MailIndexMessage",
    "MailNotificationFolders",
    "MailViewInterest",
    "MutedThread",
    "OwnChange",
    "PushCandidate",
    "PushKey",
    "PushSubscription",
    "QuickView",
    "QuickViewPlace",
    "ReceiptAnswered",
    "ReceiptReturned",
    "RemoteContentSender",
    "RemoteImageCopy",
    "RuleFolderStatus",
    "RuleSet",
    "RuleSetFolder",
    "SavedText",
    "SavedView",
    "ScheduledSend",
    "SenderViewPreference",
    "Snooze",
    "SsoLoginState",
    "SuggestionDismissal",
    "Tag",
    "TransferLedger",
    "TriageSignal",
    "User",
    "UserSession",
    "Vacation",
    "VacationReplied",
]
