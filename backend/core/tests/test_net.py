"""`mailroom_core.net`: which addresses a mail server may be connected to at, with a scripted
resolver, over the loopback only."""

import ipaddress
import logging
import socket
from typing import TYPE_CHECKING

import pytest

from mailroom_core.mail import Envelope, MailConnections, MailError, Timeouts
from mailroom_core.net import InternalAddressError, InternalHosts, connect
from mailroom_core.send import SmtpSender, verify_smtp
from mailroom_core.testing import SmtpStub, test_account, unverified_context
from mailroom_core.testing.mail_servers import ImapTestServer

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

SETTING = "THE_SETTING"
NONE = InternalHosts(SETTING)
LOOPBACK = InternalHosts(SETTING, networks=(ipaddress.ip_network("127.0.0.0/8"),))
PUBLIC = "93.184.215.14"

type Resolve = Callable[..., None]


@pytest.fixture
def resolves(monkeypatch: pytest.MonkeyPatch) -> Resolve:
    """Has every name resolve to the addresses given, whatever the port."""

    def to(*addresses: str) -> None:
        def answer(_host: str, port: int, **_options: object) -> list[tuple[object, ...]]:
            return [
                (
                    socket.AF_INET6 if ":" in address else socket.AF_INET,
                    socket.SOCK_STREAM,
                    0,
                    "",
                    (address, port, 0, 0) if ":" in address else (address, port),
                )
                for address in addresses
            ]

        monkeypatch.setattr(socket, "getaddrinfo", answer)

    return to


@pytest.fixture
def attempts(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The addresses connections were tried to; each is refused, but for the loopback's."""
    tried: list[str] = []
    real = socket.socket.connect

    def attempt(self: socket.socket, target: tuple[str, int]) -> None:
        tried.append(target[0])
        if not target[0].startswith("127."):
            raise ConnectionRefusedError
        real(self, target)

    monkeypatch.setattr(socket.socket, "connect", attempt)
    return tried


@pytest.fixture
def listener() -> Iterator[int]:
    with socket.create_server(("127.0.0.1", 0)) as server:
        yield server.getsockname()[1]


INTERNAL = [
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.5",
    "64:ff9b::a00:5",
    "2002:a00:5::1",
]


@pytest.mark.parametrize("address", INTERNAL)
def test_an_internal_address_is_refused_before_any_connection(
    resolves: Resolve, attempts: list[str], address: str
) -> None:
    resolves(address)
    with pytest.raises(InternalAddressError) as refused:
        connect("mail.example.org", 993, 1, NONE)
    assert attempts == []
    assert address in str(refused.value)
    assert SETTING in str(refused.value)


@pytest.mark.parametrize("address", [PUBLIC, "2606:2800:21f:cb07::1", "64:ff9b::808:808"])
def test_a_public_address_is_tried(resolves: Resolve, attempts: list[str], address: str) -> None:
    resolves(address)
    with pytest.raises(ConnectionRefusedError):
        connect("mail.example.org", 993, 1, NONE)
    assert attempts == [address]


@pytest.mark.parametrize("host", ["127.0.0.1", "127.1", "2130706433", "0x7f.1", "localhost"])
def test_an_address_written_as_the_host_is_checked_as_resolved(
    attempts: list[str], host: str
) -> None:
    with pytest.raises(InternalAddressError):
        connect(host, 993, 1, NONE)
    assert attempts == []


def test_only_the_addresses_allowed_are_tried(
    resolves: Resolve, attempts: list[str], caplog: pytest.LogCaptureFixture
) -> None:
    resolves("fd00::1", PUBLIC, "10.0.0.5", "8.8.8.8")
    with (
        caplog.at_level(logging.WARNING, "mailroom_core.mail"),
        pytest.raises(ConnectionRefusedError),
    ):
        connect("mail.example.org", 993, 1, NONE)
    assert attempts == [PUBLIC, "8.8.8.8"]
    # Why the others were not tried is said, as it may be why nothing answered.
    (record,) = caplog.records
    assert "fd00::1, 10.0.0.5" in record.__dict__["error"]


def test_every_connection_is_checked_again(
    resolves: Resolve, attempts: list[str], listener: int
) -> None:
    resolves("127.0.0.1")
    connect("mail.example.org", listener, 1, LOOPBACK).close()
    resolves("10.0.0.5")
    with pytest.raises(InternalAddressError):
        connect("mail.example.org", listener, 1, LOOPBACK)
    assert attempts == ["127.0.0.1"]


def test_the_name_is_resolved_once(
    monkeypatch: pytest.MonkeyPatch, attempts: list[str], listener: int
) -> None:
    """A name that answers a public address, then an internal one, gets one lookup."""
    lookups = iter([PUBLIC, "127.0.0.1"])

    def answer(_host: str, port: int, **_options: object) -> list[tuple[object, ...]]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", (next(lookups), port))]

    monkeypatch.setattr(socket, "getaddrinfo", answer)
    with pytest.raises(ConnectionRefusedError):
        connect("mail.example.org", listener, 1, NONE)
    assert attempts == [PUBLIC]
    assert next(lookups) == "127.0.0.1"


@pytest.mark.parametrize(
    ("internal", "host", "address", "allowed"),
    [
        (InternalHosts("S", frozenset({"mail.lan"})), "Mail.LAN.", "10.0.0.5", True),
        (InternalHosts("S", frozenset({"mail.lan"})), "other.lan", "10.0.0.5", False),
        (InternalHosts("S", frozenset({"mail.lan"})), "x.mail.lan", "10.0.0.5", False),
        (
            InternalHosts("S", networks=(ipaddress.ip_network("10.0.0.0/24"),)),
            "a",
            "10.0.0.5",
            True,
        ),
        (
            InternalHosts("S", networks=(ipaddress.ip_network("10.0.0.0/24"),)),
            "a",
            "10.0.1.5",
            False,
        ),
        (
            InternalHosts("S", networks=(ipaddress.ip_network("10.0.0.0/24"),)),
            "a",
            "::ffff:10.0.0.5",
            True,
        ),
        (InternalHosts("S", networks=(ipaddress.ip_network("fd00::/8"),)), "a", "fd00::1", True),
        (InternalHosts("S", networks=(ipaddress.ip_network("fd00::/8"),)), "a", "10.0.0.5", False),
    ],
)
def test_what_a_host_lists_is_allowed(
    internal: InternalHosts, host: str, address: str, allowed: bool
) -> None:
    assert internal.allows(host, ipaddress.ip_address(address)) is allowed


def test_a_name_with_no_address_is_no_internal_one(resolves: Resolve) -> None:
    resolves()
    with pytest.raises(OSError, match="no address") as failed:
        connect("mail.example.org", 993, 1, NONE)
    assert not isinstance(failed.value, InternalAddressError)


def shown(error: MailError) -> None:
    """An `internal_host` that names the setting, and no address."""
    assert error.code == "internal_host"
    assert SETTING in error.message
    assert "127.0.0.1" not in error.message


@pytest.mark.parametrize("tls", ["implicit", "starttls"])
def test_imap_refuses_an_internal_server(
    tls: str, listener: int, attempts: list[str], caplog: pytest.LogCaptureFixture
) -> None:
    account = test_account(
        1,
        "me",
        ImapTestServer("127.0.0.1", listener),
        imap={"host": "127.0.0.1", "port": listener, "tls": tls},
    )
    mail = MailConnections(
        {1: account}.get, lambda _id: "pass", ssl_context=unverified_context(), internal=NONE
    )
    with caplog.at_level(logging.WARNING), pytest.raises(MailError) as pooled:
        mail.folders(1)
    shown(pooled.value)
    with pytest.raises(MailError) as tested:
        mail.test_login(1)
    shown(tested.value)
    assert mail.reachability(1).code == "internal_host"
    assert attempts == []
    # The operator's log says which address, and what to change.
    logged = [record.__dict__["error"] for record in caplog.records]
    assert "127.0.0.1" in logged[0]
    assert SETTING in logged[0]


def test_imap_reaches_an_allowed_one(listener: int, attempts: list[str]) -> None:
    account = test_account(1, "me", ImapTestServer("127.0.0.1", listener))
    mail = MailConnections(
        {1: account}.get,
        lambda _id: "pass",
        ssl_context=unverified_context(),
        timeouts=Timeouts(probe=0.2),
        internal=LOOPBACK,
    )
    # Nothing answers there: connected to, then no greeting.
    assert mail.reachability(1).code == "timeout"
    assert attempts == ["127.0.0.1"]


def smtp_sender(stub: SmtpStub, internal: InternalHosts) -> SmtpSender:
    account = test_account(1, "me", ImapTestServer("127.0.0.1", 9), smtp=stub.smtp())
    return SmtpSender(
        {1: account}.get,
        lambda _id: "pass",
        ssl_context=SmtpStub.trusted_context(),
        internal=internal,
    )


ENVELOPE = Envelope("me@example.org", ("ana@example.org",))
RAW = b"From: me@example.org\r\n\r\nHi\r\n"


def test_smtp_refuses_an_internal_server(caplog: pytest.LogCaptureFixture) -> None:
    with SmtpStub() as stub:
        with caplog.at_level(logging.WARNING), pytest.raises(MailError) as refused:
            smtp_sender(stub, NONE).send(1, ENVELOPE, RAW)
        account = test_account(1, "me", ImapTestServer("127.0.0.1", 9), smtp=stub.smtp())
        assert verify_smtp(account, "pass", internal=NONE) == "internal_host"
        assert stub.commands == []
    shown(refused.value)
    assert SETTING in caplog.records[0].__dict__["error"]


@pytest.mark.parametrize("tls", ["implicit", "starttls"])
def test_smtp_checks_the_certificate_against_the_name(
    tls: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Connected to by address, the server must still prove the host's name."""
    with SmtpStub(tls=tls) as stub:  # type: ignore[arg-type]
        smtp_sender(stub, LOOPBACK).send(1, ENVELOPE, RAW)
        assert len(stub.messages) == 1

        def answer(_host: str, port: int, **_options: object) -> list[tuple[object, ...]]:
            return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", ("127.0.0.1", port))]

        monkeypatch.setattr(socket, "getaddrinfo", answer)
        account = test_account(
            1,
            "me",
            ImapTestServer("127.0.0.1", 9),
            smtp={**stub.smtp(), "host": "not-the-stub.example.org"},
        )
        failed = verify_smtp(
            account, "pass", ssl_context=SmtpStub.trusted_context(), internal=LOOPBACK
        )
        assert failed == "unreachable"
