"""The account and limit settings: core's half of `src/config/schema.ts` (`settingsSchema`).

The same rules hold for every edit on the settings page and for plain config
(`mail.connections_from`).
"""

import re
from functools import cache
from typing import TYPE_CHECKING, Annotated, Final, Literal, NewType, get_args
from zoneinfo import available_timezones

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    Strict,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    ValidationError,
)

from mailroom_core.config.errors import ConfigError, ConfigIssue, config_problem, validation_issues

if TYPE_CHECKING:
    from collections.abc import Callable

type SendMode = Literal["off", "drafts", "approval", "direct"]
SEND_MODES: Final[tuple[SendMode, ...]] = get_args(SendMode.__value__)
type AccountColour = Literal[
    "slate", "red", "orange", "amber", "green", "teal", "sky", "blue", "violet", "pink"
]
"""The colours an account can be shown in."""

MAX_SAFE_INTEGER: Final = 2**53 - 1
"""The largest integer a JavaScript number holds exactly: the TypeScript server's bound on
integers and durations, kept so that settings it accepted still load."""

TimeZoneName = NewType("TimeZoneName", str)
"""An IANA time zone known here: made by `time_zone_name` or by a `TimeZone` field only."""
_TIME_ZONE_PROBLEM = 'must be an IANA time zone, e.g. "Europe/Rome"'


@cache
def _time_zones() -> dict[str, str]:
    return {zone.lower(): zone for zone in available_timezones()}


def _canonical_time_zone(zone: str) -> str | None:
    """The IANA name `zone` spells in any letter case, as Intl accepts it; None if unknown."""
    return _time_zones().get(zone.lower()) if zone.isascii() else None


def time_zone_name(zone: str) -> TimeZoneName:
    """`zone` checked as an IANA time zone and given its canonical case; raises `ConfigError`
    otherwise."""
    canonical = _canonical_time_zone(zone)
    if canonical is None:
        raise ConfigError(f"time zone {zone!r} {_TIME_ZONE_PROBLEM}")
    return TimeZoneName(canonical)


def _check_time_zone(zone: TimeZoneName) -> TimeZoneName:
    canonical = _canonical_time_zone(zone)
    if canonical is None:
        raise config_problem(_TIME_ZONE_PROBLEM)
    return TimeZoneName(canonical)


TimeZone = Annotated[TimeZoneName, Strict(), AfterValidator(_check_time_zone)]
"""A config field holding an IANA time zone, e.g. `Europe/Rome`."""

# zod's email check, so that both servers accept the same addresses.
_EMAIL = re.compile(
    r"(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}"
)
_RECIPIENT_RULE = re.compile(r"(?:[^\s@]+@|@)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


def _matching(pattern: re.Pattern[str], message: str) -> Callable[[str], str]:
    def check(text: str) -> str:
        if pattern.fullmatch(text) is None:
            raise config_problem(message)
        return text

    return check


AccountId = Annotated[StrictInt, Field(ge=1, le=MAX_SAFE_INTEGER)]
"""An account's id: a positive integer, which the app allocates and never reuses."""
NonEmpty = Annotated[StrictStr, Field(min_length=1)]
_Email = Annotated[StrictStr, AfterValidator(_matching(_EMAIL, "Invalid email address"))]
_RecipientRule = Annotated[
    StrictStr,
    AfterValidator(
        _matching(
            _RECIPIENT_RULE,
            "must be an address (ana@example.org) or @ plus a domain (@example.org)",
        )
    ),
]
"""An exact recipient or a whole domain: `ana@example.org`, `@example.org`."""
_Count = Annotated[StrictInt, Field(ge=1, le=MAX_SAFE_INTEGER)]


def _not_blank(text: str) -> str:
    if not text.strip():
        raise config_problem("must not be blank")
    return text


_AccountName = Annotated[StrictStr, Field(min_length=1, max_length=64), AfterValidator(_not_blank)]
_AUTHSERV_ID = re.compile(r"[A-Za-z0-9!#$%&'*+.^_`{|}~-]+")
"""An RFC 2045 token, as an Authentication-Results authserv-id is written (RFC 8601, 2.2)."""


_AuthservId = Annotated[
    StrictStr,
    Field(min_length=1, max_length=253),
    AfterValidator(
        _matching(_AUTHSERV_ID, "must be a host name such as mx.google.com, with no spaces")
    ),
]


class StrictModel(BaseModel):
    """Base of the config models: unknown keys are an error, what is parsed is read-only."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class Endpoint(StrictModel):
    """Host, port and TLS mode of an account's IMAP or SMTP server."""

    host: NonEmpty
    port: Annotated[StrictInt, Field(ge=1, le=65_535)]
    tls: Literal["implicit", "starttls"]


class Identity(StrictModel):
    """An address an account may send from, with an optional display name."""

    address: _Email
    name: NonEmpty | None = None
    default: StrictBool = False


class PasswordAuth(StrictModel):
    """A password, stored sealed in the database, sent as the login's password."""

    type: Literal["password"]


class OAuth2Auth(StrictModel):
    """Signed in through the provider (OAuth2): the host keeps the provider's tokens and gives an
    access token where a password would go, which the login sends by SASL `XOAUTH2`."""

    type: Literal["xoauth2"]
    provider: Literal["google", "microsoft"]


type AccountAuth = Annotated[PasswordAuth | OAuth2Auth, Field(discriminator="type")]


class AccountConfig(StrictModel):
    """One mail account: login, send mode, servers, identities and auto-approved recipients;
    the name and colour it is shown with; the authentication server its mail is checked by."""

    id: AccountId
    name: _AccountName | None = None
    """What the user calls the account; unset, listings show its login."""
    colour: AccountColour | None = None
    authserv_id: _AuthservId | None = None
    """The authentication server whose Authentication-Results this account's mail is checked by
    (RFC 8601): only the topmost field of this id counts. Unset, no result is believed."""
    login: NonEmpty
    send_mode: SendMode
    auth: AccountAuth
    imap: Endpoint
    smtp: Endpoint
    identities: Annotated[tuple[Identity, ...], Field(min_length=1)]
    auto_approve: tuple[_RecipientRule, ...] = ()
    """Recipients (`addr@x` or `@domain`) sent directly in `approval` mode."""


class Limits(StrictModel):
    """Sends per hour and recipients per send, body characters a read shows, attachment size,
    and the size of a message moved to another account."""

    send_per_hour: _Count = 20
    max_recipients: _Count = 10
    body_chars: Annotated[StrictInt, Field(ge=500, le=MAX_SAFE_INTEGER)] = 6000
    attachment_max_mb: Annotated[StrictFloat, Field(gt=0, allow_inf_nan=False)] = 10.0
    move_max_mb: Annotated[StrictFloat, Field(gt=0, allow_inf_nan=False)] = 25.0
    """A message moved to another account is held whole while it is copied."""


class CoreSettings(StrictModel):
    """Accounts and limits, as stored; only `core_settings_or_issues` makes one with its rules."""

    limits: Limits = Limits()
    account: tuple[AccountConfig, ...] = ()


def core_settings_or_issues(raw: object) -> CoreSettings | tuple[ConfigIssue, ...]:
    """The settings, valid and with a lone identity made the default; else what is wrong."""
    try:
        settings = CoreSettings.model_validate({} if raw is None else raw)
    except ValidationError as error:
        return tuple(validation_issues(error))
    issues = _cross_check(settings)
    if issues:
        return issues
    # A single identity is the default one whether or not it says so.
    return settings.model_copy(
        update={
            "account": tuple(
                acc.model_copy(
                    update={"identities": (acc.identities[0].model_copy(update={"default": True}),)}
                )
                if len(acc.identities) == 1
                else acc
                for acc in settings.account
            )
        }
    )


def _cross_check(settings: CoreSettings) -> tuple[ConfigIssue, ...]:
    issues: list[ConfigIssue] = []
    ids: set[int] = set()
    logins: set[str] = set()
    addresses: dict[str, AccountConfig] = {}
    for i, acc in enumerate(settings.account):
        if acc.id in ids:
            issues.append(ConfigIssue(("account", i, "id"), f"duplicate account id {acc.id}"))
        ids.add(acc.id)
        # Tools accept a login in any case, so two logins differing only in case would be
        # ambiguous.
        login = acc.login.lower()
        if login in logins:
            issues.append(ConfigIssue(("account", i, "login"), f'duplicate login "{acc.login}"'))
        logins.add(login)

        defaults = sum(identity.default for identity in acc.identities)
        if len(acc.identities) > 1 and defaults != 1:
            issues.append(
                ConfigIssue(
                    ("account", i, "identities"),
                    f"exactly one identity must be marked default (found {defaults})",
                )
            )
        for j, identity in enumerate(acc.identities):
            address = identity.address.lower()
            owner = addresses.get(address)
            if owner is not None:
                issues.append(
                    ConfigIssue(
                        ("account", i, "identities", j, "address"),
                        f'identity {address} is already used by account "{_label(owner)}"',
                    )
                )
            addresses[address] = acc
    return tuple(issues)


def _label(account: AccountConfig) -> str:
    return account.name or account.login
