"""Users: who signs in, with which password, and their time zones."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final, Literal, get_args

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from mailroom.auth.app_access import revoke_app_access
from mailroom.auth.appearance import valid_choices
from mailroom.auth.password import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hash_password
from mailroom.auth.sessions import end_user_sessions
from mailroom.models import BlockedSignIn, ExternalIdentity, RemoteImageCopy, User, UserSession
from mailroom_core.config import ConfigError, TimeZoneName, time_zone_name

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sqlalchemy.orm import Session

    from mailroom.auth.appearance import AppearanceChange

_USERNAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
DEFAULT_TIME_ZONE: Final = time_zone_name("UTC")
"""The zone of a user who has set none."""


class UserError(ValueError):
    """A request about users that cannot be met. The message is safe to show; ``code`` names the
    case for a client that words it itself."""

    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


def normalized_username(raw: str) -> str:
    """Usernames compare case-insensitively, so they are stored lowercase."""
    username = raw.strip().lower()
    if not _USERNAME.fullmatch(username):
        msg = (
            "A username is 1-64 characters: letters, digits, '.', '_' or '-', "
            "starting with a letter or digit."
        )
        raise UserError(msg, "username_invalid")
    return username


def _checked_password(password: str) -> str:
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        msg = f"A password is {MIN_PASSWORD_LENGTH}-{MAX_PASSWORD_LENGTH} characters."
        raise UserError(msg, "password_length")
    return password


def user_by_username(db: Session, username: str) -> User | None:
    try:
        normalized = normalized_username(username)
    except UserError:
        return None
    return db.scalar(select(User).where(User.username == normalized))


def user_by_id(db: Session, user_id: int) -> User | None:
    return db.get(User, user_id)


def list_users(db: Session) -> list[User]:
    return list(db.scalars(select(User).order_by(User.username)))


def user_count(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(User)) or 0


def create_user(db: Session, username: str, password: str, *, is_admin: bool = False) -> User:
    user = User(
        username=normalized_username(username),
        password_hash=hash_password(_checked_password(password)),
        is_admin=is_admin,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        msg = f"The username {user.username!r} is taken."
        raise UserError(msg, "username_taken") from exc
    return user


def set_password(
    db: Session,
    user: User,
    password: str,
    *,
    keep_session: str | None = None,
    revoke_access: bool = False,
) -> None:
    """Replace ``user``'s password and end their sessions but ``keep_session`` (a raw token): a
    reset signs them out everywhere, their own change everywhere else. With
    ``revoke_access``, their API tokens and connected apps end in the same transaction."""
    user.password_hash = hash_password(_checked_password(password))
    end_user_sessions(db, user, keep=keep_session)
    log_revoked = revoke_app_access(db, user.id) if revoke_access else None
    db.commit()
    if log_revoked is not None:
        log_revoked()


def known_time_zone(zone: str | None) -> TimeZoneName | None:
    """``zone`` as kept, checked again; None when unset or no longer known here."""
    if zone is None:
        return None
    try:
        return time_zone_name(zone)
    except ConfigError:
        return None


def time_zone_of(db: Session, user_id: int) -> TimeZoneName:
    """The user's home time zone, that of what runs without them (vacation replies, filters, the
    index's age limit): ``DEFAULT_TIME_ZONE`` while unset (or no longer known here)."""
    zone = db.scalar(select(User.time_zone).where(User.id == user_id))
    return known_time_zone(zone) or DEFAULT_TIME_ZONE


def reader_time_zone(db: Session, user_id: int) -> TimeZoneName:
    """The zone the user is likely in now: that of the device that told its zone last, as each does
    when the user comes back to it (its session still live), else their home zone."""
    zone = db.scalar(
        select(UserSession.time_zone)
        .where(
            UserSession.user_id == user_id,
            UserSession.expires_at > datetime.now(UTC),
            UserSession.time_zone.is_not(None),
        )
        .order_by(UserSession.time_zone_at.desc().nulls_last(), UserSession.id.desc())
        .limit(1)
    )
    return known_time_zone(zone) or time_zone_of(db, user_id)


def set_time_zone(db: Session, user: User, zone: TimeZoneName | None) -> None:
    """Keep ``zone`` as ``user``'s home time zone; None unsets it."""
    user.time_zone = zone
    db.commit()


def set_mark_read_subfolders(db: Session, user: User, subfolders: bool) -> None:
    """Keep whether ``user``'s "mark all as read" takes a folder's subfolders by default."""
    user.mark_read_subfolders = subfolders
    db.commit()


def set_inbox_subfolders(db: Session, user: User, included: bool) -> None:
    """Keep whether ``user``'s *All inboxes* takes in INBOX's subfolders."""
    user.inbox_subfolders = included
    db.commit()


def set_image_proxy(db: Session, user: User, proxied: bool) -> None:
    """Keep whether the remote images ``user`` shows load through the image proxy. Without it no
    copy fetched on arrival is answered: they go."""
    user.image_proxy = proxied
    if not proxied:
        _forget_copies(db, user)
    db.commit()


ImagesOnArrival = Literal["off", "trusted", "everyone"]
"""Whose remote images are fetched as their mail arrives (``mailroom.mail.arrival_images``):
``trusted``, the senders whose images the user always shows."""


def set_images_on_arrival(db: Session, user: User, whose: ImagesOnArrival) -> None:
    """Keep whose remote images are fetched as ``user``'s mail arrives; ``off`` drops the copies
    there are."""
    user.images_on_arrival = whose
    if whose == "off":
        _forget_copies(db, user)
    db.commit()


def _forget_copies(db: Session, user: User) -> None:
    db.execute(delete(RemoteImageCopy).where(RemoteImageCopy.user_id == user.id))


def set_learning(db: Session, user: User, from_triage: bool, *, from_agents: bool) -> None:
    """Keep whether ``user``'s own triage, and their agents', is noted for filter suggestions."""
    user.learn_from_triage = from_triage
    user.learn_from_agents = from_agents
    db.commit()


def inbox_subfolders_of(db: Session, user_id: int) -> bool:
    """Whether the user's *All inboxes* takes in INBOX's subfolders."""
    return db.scalar(select(User.inbox_subfolders).where(User.id == user_id)) is True


BuiltInView = Literal[
    "all_inboxes", "all_sent", "all_drafts", "all_archive", "all_junk", "all_trash"
]
"""A key of the web's built-in views (``mailroom.mail.saved_views``)."""
BUILT_IN_VIEWS: Final[tuple[BuiltInView, ...]] = get_args(BuiltInView)
"""The built-in views, in the sidebar's order."""


def shown_views(user: User) -> list[str]:
    """The built-in views ``user``'s sidebar shows, in the sidebar's order."""
    return [key for key in BUILT_IN_VIEWS if key in user.shown_views]


def set_shown_views(db: Session, user: User, keys: Sequence[str]) -> None:
    """Keep which built-in views ``user``'s sidebar shows: those of ``keys`` (each one of
    ``BUILT_IN_VIEWS``)."""
    user.shown_views = [key for key in BUILT_IN_VIEWS if key in keys]
    db.commit()


def set_conversations(db: Session, user: User, grouped: bool) -> None:
    """Keep whether ``user``'s message lists are grouped by conversation."""
    user.conversations = grouped
    db.commit()


NotificationAction = Literal["archive", "read", "handled", "star", "trash"]
"""What a new-mail notification's button can do, as its service worker names it."""
NOTIFICATION_ACTIONS: Final[tuple[NotificationAction, ...]] = get_args(NotificationAction)
MAX_NOTIFICATION_ACTIONS: Final = 2
"""The buttons a notification offers at most: what Chromium shows (``Notification.maxActions``)."""


def set_notification_actions(
    db: Session, user: User, actions: Sequence[NotificationAction]
) -> None:
    """Keep the buttons ``user``'s new-mail notifications offer, in order (each once)."""
    user.notification_actions = list(dict.fromkeys(actions))
    db.commit()


def notification_actions_of(db: Session, user_id: int) -> list[str]:
    """The buttons the user's new-mail notifications offer, in order."""
    actions = db.scalar(select(User.notification_actions).where(User.id == user_id))
    return [each for each in actions or () if each in NOTIFICATION_ACTIONS]


UNDO_SEND_SECONDS: Final = 30
"""The longest a user's Send can wait for an Undo."""


def set_undo_send(db: Session, user: User, seconds: int) -> None:
    """Keep how long ``user``'s Send waits for an Undo; 0 sends at once."""
    user.undo_send_seconds = seconds
    db.commit()


def set_appearance(db: Session, user: User, change: AppearanceChange) -> None:
    """Keep ``change``'s choices of how ``user``'s web looks, over the ones they made before
    (those no longer options dropped). The row is read again and locked first, so two changes
    at once (two quick clicks, two tabs) each keep the other's choices."""
    db.refresh(user, with_for_update=True)
    user.appearance = {**valid_choices(user.appearance), **change.chosen()}
    db.commit()


INDEX_MAX_AGE_DAYS: Final = 36500
"""The longest age limit of the mail index, a user's or the instance's (a hundred years)."""


def set_index_max_age(db: Session, user: User, days: int | None) -> None:
    """Keep ``user``'s own age limit of the mail index; None: none."""
    user.index_max_age_days = days
    db.commit()


def reset_password(
    db: Session, user: User, password: str, *, by: User, revoke_access: bool = False
) -> None:
    """An admin sets ``user``'s password and signs them out everywhere. Not their own, which needs
    the current password like anyone else's."""
    if user.id == by.id:
        msg = "Change your own password on your profile."
        raise UserError(msg, "cannot_reset_self")
    set_password(db, user, password, revoke_access=revoke_access)


def sign_out_user(db: Session, user: User, *, by: User, revoke_access: bool = False) -> None:
    """An admin ends every session of ``user``, whatever way they sign in, and with
    ``revoke_access`` their API tokens and connected apps. Not their own, which they end on their
    profile."""
    if user.id == by.id:
        msg = "End your own sessions on your profile."
        raise UserError(msg, "cannot_sign_out_self")
    end_user_sessions(db, user)
    log_revoked = revoke_app_access(db, user.id) if revoke_access else None
    db.commit()
    if log_revoked is not None:
        log_revoked()


def _lock_for_admin(db: Session, user: User, by: User) -> bool:
    """Lock the rows of ``user`` and of ``by``, the admin acting on them, in id order; whether
    ``user`` is still there. Two admins acting on each other at once follow one another, and the
    second is refused if the first removed them or took their admin away: so the one acting stays
    an admin, and there is always one."""
    locked: dict[int, bool] = {
        row.id: row.is_admin
        for row in db.execute(
            select(User.id, User.is_admin)
            .where(User.id.in_((user.id, by.id)))
            .order_by(User.id)
            .with_for_update()
        )
    }
    if by.id not in locked:
        db.rollback()
        msg = "You have been removed."
        raise UserError(msg, "remover_gone")
    if not locked[by.id]:
        db.rollback()
        msg = "You are no longer an admin."
        raise UserError(msg, "no_longer_admin")
    return user.id in locked


def block_sign_ins(db: Session, user: User) -> None:
    """Keep ``user``'s linked sign-ins from signing anyone up once they are removed; leaves the
    commit to the caller."""
    identities = db.execute(
        select(ExternalIdentity.issuer, ExternalIdentity.subject).where(
            ExternalIdentity.user_id == user.id
        )
    ).all()
    if identities:
        rows = [
            {"issuer": row.issuer, "subject": row.subject, "username": user.username}
            for row in identities
        ]
        db.execute(insert(BlockedSignIn).values(rows).on_conflict_do_nothing())


def blocked_sign_ins(db: Session) -> list[BlockedSignIn]:
    """The sign-ins blocked, the latest first."""
    latest = BlockedSignIn.blocked_at.desc(), BlockedSignIn.id
    return list(db.scalars(select(BlockedSignIn).order_by(*latest)))


def unblock_sign_in(db: Session, blocked_id: int) -> bool:
    """Let a blocked sign-in sign up again; ``False`` when there is no such one."""
    gone = db.scalar(
        delete(BlockedSignIn).where(BlockedSignIn.id == blocked_id).returning(BlockedSignIn.id)
    )
    db.commit()
    return gone is not None


def set_admin(db: Session, user: User, is_admin: bool, *, by: User) -> bool:
    """An admin makes ``user`` an admin or takes it away; whether that changed anything. Never
    their own, so that there is always an admin."""
    if user.id == by.id:
        msg = "You cannot change whether you are an admin yourself."
        raise UserError(msg, "cannot_change_own_admin")
    if not _lock_for_admin(db, user, by):
        db.rollback()
        msg = "They have been removed."
        raise UserError(msg, "user_gone")
    db.refresh(user)
    changed = user.is_admin != is_admin
    user.is_admin = is_admin
    db.commit()
    return changed


def remove_user(
    db: Session,
    user: User,
    *,
    by: User,
    before_delete: Callable[[Session, int], None] | None = None,
) -> None:
    """Their sessions go with them, and whatever ``before_delete`` removes in the same
    transaction (called with the user's id once their row is locked; nothing is removed if it
    raises). Nobody removes themselves, so the admin doing it remains and there is always one
    (``_lock_for_admin``)."""
    if user.id == by.id:
        msg = "You cannot remove yourself."
        raise UserError(msg, "cannot_remove_self")
    if _lock_for_admin(db, user, by):  # else someone else removed them first
        block_sign_ins(db, user)
        if before_delete is not None:
            try:
                before_delete(db, user.id)
            except BaseException:
                db.rollback()
                raise
        db.delete(user)
    db.commit()
