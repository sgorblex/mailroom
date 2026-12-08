from __future__ import annotations

from datetime import date, datetime
from typing import Any, Final

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from mailroom.models.base import Base
from mailroom.models.user import User

_TRIGGER_CHECK: Final = "trigger IN ('automatic', 'scheduled', 'manual')"
"""What starts a rule set's runs."""
_RUN_TRIGGER_CHECK: Final = "trigger IN ('automatic', 'scheduled', 'manual', 'new_mail')"
"""What started a run (``manual``: Run now or a dry run); ``new_mail`` is what ``automatic`` was
called, kept by the runs that recorded it."""
_RUN_CAUSE_CHECK: Final = "cause IN ('arrival', 'mark', 'rule_set', 'schedule', 'user', 'agent')"
"""What happened that queued a run (``FilterRun.cause``)."""

_MARKER_CHECK: Final = "mark IN ('none', 'starred', 'handled')"


class RuleSet(Base):
    """Ordered filters for one folder of one of the user's accounts, for INBOX of each of their
    accounts, or for folders the user chose of any of their accounts (``RuleSetFolder``), and what
    triggers them. The account lives in mailroom-core's schema ``core``, keyed by its id there."""

    __tablename__ = "rule_set"
    __table_args__ = (
        CheckConstraint(_TRIGGER_CHECK, name="trigger"),
        CheckConstraint(_MARKER_CHECK, name="mark"),
        # An interval exactly when scheduled, and a positive one.
        CheckConstraint(
            "(trigger = 'scheduled') = (interval_minutes IS NOT NULL)", name="interval"
        ),
        CheckConstraint("interval_minutes > 0", name="interval_positive"),
        CheckConstraint("kind IN ('user', 'mute')", name="kind"),
        CheckConstraint("account_id IS NOT NULL OR kind = 'user'", name="all_accounts"),
        # One muting rule set per account.
        Index(
            "uq_rule_set_mute",
            "user_id",
            "account_id",
            unique=True,
            postgresql_where=text("kind = 'mute'"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    """None: every account of the user's whose Run filters is on, each run on one of them
    (``FilterRun.account_id``), on INBOX only; or, with no ``folder``, the chosen folders."""
    folder: Mapped[list[str]] = mapped_column(ARRAY(Text))
    """Path segments, as the server's delimiter splits them: ``["Archive", "2026"]``. Empty for a
    rule set on chosen folders (``RuleSetFolder``)."""
    name: Mapped[str] = mapped_column(String(200))
    trigger: Mapped[str] = mapped_column(Text)
    interval_minutes: Mapped[int | None] = mapped_column(Integer)
    marker: Mapped[str] = mapped_column("mark", Text, server_default="none")
    """The mark the rule set limits itself to, cleared once its filters acted: ``none`` (every
    message), ``starred`` (``\\Flagged``) or ``handled`` (as the account it runs on keeps it)."""
    enabled: Mapped[bool] = mapped_column(Boolean, server_default=false())
    kind: Mapped[str] = mapped_column(Text, server_default="user")
    """``user``, or ``mute``: the account's hidden one muting threads (``mailroom.filters.mute``),
    left out of every listing and edit."""
    disabled_reason: Mapped[str | None] = mapped_column(Text)
    """Why the app turned it off, ``<code>: <message>``; cleared when the user turns it on."""
    schedule_kept: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """The user chose to keep its schedule: the web no longer offers to switch it to
    ``automatic``."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    chosen: Mapped[list[RuleSetFolder]] = relationship(
        lazy="selectin",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by=lambda: (RuleSetFolder.account_id, RuleSetFolder.folder),
    )
    """The folders of a rule set on chosen folders; empty for any other."""


NO_CHOSEN_FOLDERS: Final = "no_chosen_folders"
"""A rule set on chosen folders whose every folder's account was removed: turned off with it as its
``disabled_reason`` (``NO_CHOSEN_FOLDERS_TEXT``), and refused on again until it has a folder."""
NO_CHOSEN_FOLDERS_TEXT: Final = "The accounts of all its folders were removed: choose a folder."


def on_chosen_folders(rule_set: RuleSet) -> bool:
    """Whether the rule set runs on folders the user chose (``RuleSetFolder``)."""
    return rule_set.account_id is None and not rule_set.folder


def runs_on(rule_set: RuleSet) -> int | frozenset[int] | None:
    """The accounts the rule set runs on: its own, those of its chosen folders, or None (all)."""
    if rule_set.account_id is not None:
        return rule_set.account_id
    if on_chosen_folders(rule_set):
        return frozenset(chosen.account_id for chosen in rule_set.chosen)
    return None


class RuleSetFolder(Base):
    """A folder a rule set on chosen folders runs on: one of the user's accounts, and a path
    there. Each runs on its own, as an all-accounts rule set runs on each account
    (``FilterRun.folder``)."""

    __tablename__ = "rule_set_folder"
    __table_args__ = (
        CheckConstraint("cardinality(folder) > 0", name="folder_named"),
        UniqueConstraint("rule_set_id", "account_id", "folder"),
        Index("ix_app_rule_set_folder_account", "account_id", "folder"),
    )

    # Its own key: an array in the key would not hash in the session's identity map.
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    rule_set_id: Mapped[int] = mapped_column(ForeignKey(RuleSet.id, ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(BigInteger)
    folder: Mapped[list[str]] = mapped_column(ARRAY(Text))
    """Path segments, as ``RuleSet.folder``'s; INBOX in capitals."""


class Filter(Base):
    """One filter of a rule set, as its spec (``mailroom_core.filters.spec``)."""

    __tablename__ = "filter"
    __table_args__ = (
        # Deferred, so a reorder can swap positions within one transaction.
        UniqueConstraint(
            "rule_set_id",
            "position",
            name="uq_filter_rule_set_id_position",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    rule_set_id: Mapped[int] = mapped_column(ForeignKey(RuleSet.id, ondelete="CASCADE"))
    position: Mapped[int] = mapped_column(Integer)
    """0, 1, 2… in the rule set: the order the filters run in."""
    name: Mapped[str] = mapped_column(String(200))
    enabled: Mapped[bool] = mapped_column(Boolean, server_default=true())
    spec: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    """The user's last edit of its name, spec or switch: a reorder or a folder rename leaves it."""


class FilterMatchDay(Base):
    """How many messages a filter acted on in its real runs on one day (UTC), kept 30 days."""

    __tablename__ = "filter_match_day"

    filter_id: Mapped[int] = mapped_column(
        ForeignKey(Filter.id, ondelete="CASCADE"), primary_key=True
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    count: Mapped[int] = mapped_column(Integer)


class FilterRun(Base):
    """One run of a rule set, real or dry. Queued with no ``started_at``; the worker starts and
    finishes it."""

    __tablename__ = "filter_run"
    __table_args__ = (
        CheckConstraint(_RUN_TRIGGER_CHECK, name="trigger"),
        CheckConstraint(_RUN_CAUSE_CHECK, name="cause"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    rule_set_id: Mapped[int] = mapped_column(ForeignKey(RuleSet.id, ondelete="CASCADE"), index=True)
    account_id: Mapped[int] = mapped_column(BigInteger)
    """The account the run acted on: its rule set's, or one of an all-accounts rule set's."""
    folder: Mapped[list[str] | None] = mapped_column(ARRAY(Text))
    """The folder of a rule set on chosen folders the run acted on; None for any other rule set,
    which runs on its own folder."""
    trigger: Mapped[str] = mapped_column(Text)
    cause: Mapped[str | None] = mapped_column(Text)
    """What queued it: ``arrival`` (mail arriving in the folder), ``mark`` (one set or cleared
    there), ``rule_set`` (another run's actions: ``woken_by``), ``schedule``, ``user`` (Run now
    or a dry run at the web) or ``agent`` (the same over MCP or an API token). Null for a Run now
    or dry run from before it was kept."""
    dry_run: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """The filter engine's folder report, each filter's entry with its ``filter_id``
    (``mailroom.filters.runs.labelled_report``)."""
    error: Mapped[str | None] = mapped_column(Text)
    woken_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("app.filter_run.id", ondelete="SET NULL"), index=True
    )
    """The run whose actions woke it."""
    depth: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    """How many runs woke one another before it: 0 unless a run woke it."""
    chain_stopped: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """Its actions concerned rule sets it did not wake, at ``mailroom.filters.wake.MAX_DEPTH``."""


class MutedThread(Base):
    """A conversation the user muted on one account: its new messages in INBOX arrive marked read,
    by the account's ``mute`` rule set. Named by Message-IDs (seeded from the message muted, each
    message matched since added, ``mailroom.filters.mute.MAX_IDS`` at most) and on Gmail by its
    thread id."""

    __tablename__ = "muted_thread"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    account_id: Mapped[int] = mapped_column(BigInteger)
    message_ids: Mapped[list[str]] = mapped_column(JSONB)
    """Angle brackets included, oldest first."""
    gm_thrid: Mapped[int | None] = mapped_column(BigInteger)
    """Gmail's ``X-GM-THRID``."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TransferLedger(Base):
    """A message a filter's move to another account copied there, by its place in that account:
    the target's runs leave it alone, so no filter moves it on or back (the loop guard); or a
    snoozed message brought back, which no run takes for new mail. Pruned
    when its folder's UIDVALIDITY changes and after ``mailroom.filters.transfers.LEDGER_DAYS``."""

    __tablename__ = "transfer_ledger"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    folder: Mapped[str] = mapped_column(Text, primary_key=True)
    """As the server names it (``INBOX`` in capitals)."""
    uid_validity: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    uid: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    message_id_hash: Mapped[str | None] = mapped_column(Text)
    """A snoozed message's Message-ID's SHA-256 (``mailroom.filters.own.message_id_hash``): on
    Gmail its return is its label added on All Mail, which only this tells apart."""
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )


class OwnChange(Base):
    """A change Mailroom itself made to mail in one folder, kept ``OWN_CHANGE_TTL`` so that the
    index's sync, finding it on the server, knows it for its own (``mailroom.filters.own``): the
    messages that arrived, by UID (COPYUID) or by their Message-ID's hash, or only how many, and the
    marks set or cleared. ``run_id``, ``rule_set_id`` and ``depth`` name the run that made it; all
    null for the web or an agent. Ids only: nothing of the mail itself."""

    __tablename__ = "own_change"
    __table_args__ = (Index("ix_app_own_change_folder", "user_id", "account_id", "folder"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(BigInteger)
    folder: Mapped[str] = mapped_column(Text)
    """As the server names it (``INBOX`` in capitals)."""
    run_id: Mapped[int | None] = mapped_column(BigInteger)
    rule_set_id: Mapped[int | None] = mapped_column(BigInteger)
    depth: Mapped[int | None] = mapped_column(SmallInteger)
    uid_validity: Mapped[int | None] = mapped_column(BigInteger)
    """Of ``uids``."""
    uids: Mapped[list[int]] = mapped_column(ARRAY(BigInteger), server_default="{}")
    """Where messages arrived, as COPYUID said."""
    message_ids: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default="{}")
    """SHA-256 of the Message-IDs of messages that arrived, where known."""
    arrivals: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    """How many messages arrived that the sync has not found yet."""
    marked: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default="{}")
    """Flags and keywords set, in lower case, and Gmail labels added as ``label:<name>``."""
    cleared: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default="{}")
    """As ``marked``, taken off."""
    marked_uids: Mapped[list[int] | None] = mapped_column(ARRAY(BigInteger))
    """The messages ``marked`` and ``cleared`` were changed on; null for every message there."""
    left: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """Messages were moved out of the folder."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class RuleFolderStatus(Base):
    """What the last check of a folder of ``automatic`` rule sets off the mail index read of it
    (``mailroom.worker.rule_folders``): STATUS's UIDVALIDITY, UIDNEXT and HIGHESTMODSEQ."""

    __tablename__ = "rule_folder_status"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    folder: Mapped[str] = mapped_column(Text, primary_key=True)
    """As the server names it (``INBOX`` in capitals)."""
    uid_validity: Mapped[int] = mapped_column(BigInteger)
    uid_next: Mapped[int] = mapped_column(BigInteger)
    highest_modseq: Mapped[int | None] = mapped_column(BigInteger)
    """None without CONDSTORE."""
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
