from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import func, select, update

from mailroom.auth.appearance import AppearanceChange
from mailroom.auth.password import password_matches
from mailroom.auth.sessions import create_session, session_user
from mailroom.auth.users import (
    DEFAULT_TIME_ZONE,
    UserError,
    create_user,
    list_users,
    reader_time_zone,
    remove_user,
    set_admin,
    set_appearance,
    set_password,
    set_time_zone,
    time_zone_of,
    user_by_username,
    user_count,
)
from mailroom.models import User, UserSession
from mailroom_core.config import time_zone_name

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


def test_create_and_find_a_user(db_session: Session) -> None:
    assert user_count(db_session) == 0
    user = create_user(db_session, "Alice", "correct horse battery staple", is_admin=True)
    assert (user.username, user.is_admin) == ("alice", True)
    assert user.password_hash.startswith("$argon2id$")
    assert user_by_username(db_session, "ALICE") == user
    assert user_by_username(db_session, "bob") is None
    assert user_by_username(db_session, "not a username") is None
    assert user_count(db_session) == 1


def test_usernames_are_unique_whatever_the_case(db_session: Session) -> None:
    create_user(db_session, "alice", "correct horse battery staple")
    with pytest.raises(UserError, match="taken"):
        create_user(db_session, "Alice", "another long password")
    assert user_count(db_session) == 1


def test_short_passwords_are_refused(db_session: Session) -> None:
    with pytest.raises(UserError, match="12-1024 characters"):
        create_user(db_session, "alice", "short")


def test_users_are_listed_by_username(db_session: Session) -> None:
    for name in ("carol", "alice", "bob"):
        create_user(db_session, name, "correct horse battery staple")
    assert [user.username for user in list_users(db_session)] == ["alice", "bob", "carol"]


def test_a_new_password_ends_the_other_sessions(db_session: Session) -> None:
    user = create_user(db_session, "alice", "correct horse battery staple")
    kept, ended = create_session(db_session, user), create_session(db_session, user)
    set_password(db_session, user, "a brand new passphrase", keep_session=kept)
    assert password_matches(user.password_hash, "a brand new passphrase")
    assert session_user(db_session, kept) == user
    assert session_user(db_session, ended) is None
    set_password(db_session, user, "yet another passphrase")
    assert session_user(db_session, kept) is None


def test_a_new_password_is_checked(db_session: Session) -> None:
    user = create_user(db_session, "alice", "correct horse battery staple")
    with pytest.raises(UserError, match="12-1024 characters"):
        set_password(db_session, user, "short")


def test_nobody_removes_themselves(db_session: Session) -> None:
    admin = create_user(db_session, "root", "correct horse battery staple", is_admin=True)
    other = create_user(db_session, "alice", "correct horse battery staple")
    create_session(db_session, other)
    with pytest.raises(UserError, match="yourself"):
        remove_user(db_session, admin, by=admin)
    remove_user(db_session, other, by=admin)
    assert [user.username for user in list_users(db_session)] == ["root"]
    assert db_session.scalar(select(func.count()).select_from(UserSession)) == 0


def test_a_removed_admin_removes_nobody(db_session: Session) -> None:
    first = create_user(db_session, "root", "correct horse battery staple", is_admin=True)
    second = create_user(db_session, "ops", "correct horse battery staple", is_admin=True)
    remove_user(db_session, second, by=first)
    with pytest.raises(UserError, match="You have been removed"):
        remove_user(db_session, first, by=second)
    assert [user.username for user in list_users(db_session)] == ["root"]


def test_an_admin_no_more_acts_on_nobody(db_session: Session) -> None:
    """Each taking the other's admin away at once: the second is refused, so one stays."""
    first = create_user(db_session, "root", "correct horse battery staple", is_admin=True)
    second = create_user(db_session, "ops", "correct horse battery staple", is_admin=True)
    assert set_admin(db_session, second, False, by=first)
    with pytest.raises(UserError, match="no longer an admin"):
        set_admin(db_session, first, False, by=second)
    with pytest.raises(UserError, match="no longer an admin"):
        remove_user(db_session, first, by=second)
    remove_user(db_session, second, by=first)
    with pytest.raises(UserError, match="They have been removed"):
        set_admin(db_session, second, True, by=first)
    assert [(user.username, user.is_admin) for user in list_users(db_session)] == [("root", True)]


def test_a_stored_zone_this_machine_no_longer_knows_reads_as_the_default(
    db_session: Session,
) -> None:
    user = create_user(db_session, "alice", "correct horse battery staple")
    db_session.execute(update(User).where(User.id == user.id).values(time_zone="Mars/Base"))
    db_session.commit()
    assert time_zone_of(db_session, user.id) == DEFAULT_TIME_ZONE


def test_the_readers_zone_is_the_device_in_use_else_their_home_zone(
    db_session: Session, user: User
) -> None:
    set_time_zone(db_session, user, time_zone_name("Europe/Rome"))
    now = datetime.now(UTC)

    def session(zone: str | None, told: timedelta, *, live: bool = True) -> None:
        db_session.add(
            UserSession(
                user_id=user.id,
                token_hash=f"{zone}{told}",
                expires_at=now + timedelta(days=1 if live else -1),
                # A tab left open is seen all the time: the zone told last is what counts.
                last_seen_at=now - timedelta(days=1) + told,
                time_zone=zone,
                time_zone_at=None if zone is None else now - told,
            )
        )
        db_session.commit()

    session(None, timedelta(0))  # a browser that never said
    session("Asia/Tokyo", timedelta(0), live=False)
    assert reader_time_zone(db_session, user.id) == "Europe/Rome"
    session("America/New_York", timedelta(hours=2))
    session("Asia/Bangkok", timedelta(hours=1))
    assert reader_time_zone(db_session, user.id) == "Asia/Bangkok"
    assert time_zone_of(db_session, user.id) == "Europe/Rome"


def test_an_appearance_change_keeps_one_saved_since_the_user_was_read(db_session: Session) -> None:
    user = create_user(db_session, "alice", "correct horse battery staple")
    assert user.appearance == {}
    # Another request (a second click, another tab) saves a choice after this one read the user.
    db_session.execute(
        update(User)
        .where(User.id == user.id)
        .values(appearance={"theme": "dark"})
        .execution_options(synchronize_session=False)
    )
    set_appearance(db_session, user, AppearanceChange(accent="violet"))
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.appearance == {"theme": "dark", "accent": "violet"}
