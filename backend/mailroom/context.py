"""What the API's front ends (the REST routes, and any other) share: the database, the secrets
subkey, the TLS context the users' mailboxes are reached with, their mail connections and the
instance's features.

``mailroom.api.main``'s lifespan builds them once and keeps them on ``app.state``
(``database_engine``, ``session_maker``, ``secrets_subkey``, ``push_subkey``, ``image_key``,
``mail_ssl_context``, ``internal_mail_hosts``, ``mail_pool``, ``send_runner``; ``features``,
``keyword_failures``, ``written_domains`` and ``html_views`` are ``create_application``'s);
``app_context`` reads them back as one ``AppContext``.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING

from mailroom.accounts.store import load_accounts, user_store
from mailroom.audit import WEB, Origin
from mailroom.auth.users import reader_time_zone
from mailroom.config.features import ALL_FEATURES
from mailroom.mail.service.read import HtmlViews, KeywordFailures, WrittenDomains
from mailroom.reach import WHOLE, Reach

if TYPE_CHECKING:
    import ssl

    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.datastructures import State

    from mailroom.accounts.store import UserAccounts
    from mailroom.config.features import Features
    from mailroom.mail.image_proxy import ImageKey
    from mailroom.mail.pool import MailPool
    from mailroom.mail.sends import SendRunner
    from mailroom_core.config import TimeZoneName
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.net import InternalHosts
    from mailroom_core.store import AccountStore


@dataclass(frozen=True, slots=True)
class AppContext:
    engine: Engine
    """The app's database; mailroom-core keeps the accounts there too (schema ``core``)."""
    session_maker: sessionmaker[Session]
    subkey: SecretsSubkey | None
    """None without ``MAILROOM_SECRETS_KEY``: no password can be stored or opened."""
    ssl_context: ssl.SSLContext
    internal_hosts: InternalHosts
    """The mail servers that may be at an internal address
    (``MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS``)."""
    mail_pool: MailPool
    """The users' IMAP connections (``mailroom.mail.pool``): the mail client's, the MCP mail
    tools', an account's login test and the folder picker's."""
    send_runner: SendRunner | None = None
    """Where sends run once admitted (``mailroom.mail.sends``); None without the mail layer."""
    features: Features = ALL_FEATURES
    """What the instance runs (``MAILROOM_FEATURES``)."""
    keyword_failures: KeywordFailures = field(default_factory=KeywordFailures)
    """The accounts whose keywords listings leave alone for a while (``account_keywords``)."""
    written_domains: WrittenDomains = field(default_factory=WrittenDomains)
    """The domains each user wrote to, kept a while (``read_message``)."""
    html_views: HtmlViews = field(default_factory=HtmlViews)
    """Messages' sanitised HTML views, kept a minute (``message_html``)."""
    reach: Reach = WHOLE
    """How far the caller reaches: less than the whole for a connected app with limits."""
    origin: Origin = WEB
    """Who calls: the user on the web, or an agent, whose sends the gate takes as an agent's."""
    image_key: ImageKey | None = None
    """What the image proxy's tokens are sealed under; None without ``MAILROOM_SECRETS_KEY``."""

    zone: TimeZoneName | None = None
    """The time zone the caller is in, when known: their device's."""

    def within(
        self, reach: Reach, origin: Origin | None = None, zone: TimeZoneName | None = None
    ) -> AppContext:
        """This context for a caller that reaches only so far, coming from ``origin`` (None: the
        same as now), in ``zone``."""
        return replace(
            self, reach=reach, origin=self.origin if origin is None else origin, zone=zone
        )

    def store(self, user_id: int) -> AccountStore:
        """The user's accounts, as mailroom-core keeps them, whatever the ``reach``: to write
        them, or for what an account already checked needs (its password, its sends)."""
        return user_store(self.engine, user_id)

    def accounts(self, user_id: int) -> UserAccounts:
        """The user's accounts within the caller's ``reach``."""
        return self.reach.within(load_accounts(self.store(user_id)))

    def time_zone(self, user_id: int) -> TimeZoneName:
        """The zone the caller reads dates in, and means its days in: ``zone``, else the user's
        own as far as it is known (``mailroom.auth.users.reader_time_zone``). What runs without
        them keeps to their home zone (``time_zone_of``)."""
        if self.zone is not None:
            return self.zone
        with self.session_maker() as db:
            return reader_time_zone(db, user_id)

    def time_zone_in(self, db: Session, user_id: int) -> TimeZoneName:
        """``time_zone``, read with ``db``."""
        return self.zone or reader_time_zone(db, user_id)

    def drop_mail_connections(self, user_id: int, account_id: int | None = None) -> None:
        """Close the user's open mail connections, of one account or of all."""
        self.mail_pool.invalidate(user_id, account_id)


def app_context(state: State) -> AppContext | None:
    """The context the lifespan left on ``state``; None while the database is unavailable."""
    engine: Engine | None = state.database_engine
    session_maker: sessionmaker[Session] | None = state.session_maker
    if engine is None or session_maker is None:
        return None
    return AppContext(
        engine=engine,
        session_maker=session_maker,
        subkey=state.secrets_subkey,
        ssl_context=state.mail_ssl_context,
        internal_hosts=state.internal_mail_hosts,
        mail_pool=state.mail_pool,
        send_runner=state.send_runner,
        features=state.features,
        keyword_failures=state.keyword_failures,
        written_domains=state.written_domains,
        html_views=state.html_views,
        image_key=state.image_key,
    )
