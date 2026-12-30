"""Connections to a server a user names, never to an internal address its host does not allow.

The address checked is the one connected to, on every connection: a name that starts resolving to
an internal address later is refused then.
"""

import ipaddress
import logging
import socket
from contextlib import suppress
from dataclasses import dataclass
from typing import Final

type IpAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
type IpNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network

_NAT64: Final = ipaddress.IPv6Network("64:ff9b::/96")
"""Where a NAT64 gateway puts the IPv4 internet (RFC 6052): the last 32 bits are the address."""

_log = logging.getLogger("mailroom_core.mail")


def is_public_address(address: IpAddress) -> bool:
    """Whether `address` is a global one, no IPv4 address hiding inside an IPv6 one (mapped or
    6to4) that is not."""
    if isinstance(address, ipaddress.IPv6Address):
        embedded = address.ipv4_mapped or address.sixtofour
        if embedded is not None and not is_public_address(embedded):
            return False
        if address.is_site_local:
            return False
    return address.is_global and not (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


class InternalAddressError(OSError):
    """Every address of a server is internal and not allowed; no connection was tried. Its text
    names the addresses, so it is for the log; `setting` alone may be shown."""

    def __init__(self, host: str, port: int, addresses: list[str], setting: str) -> None:
        """`addresses` are what `host` resolved to, `setting` where a host allows them."""
        self.setting = setting
        super().__init__(
            f"{host}:{port} is at an internal address ({', '.join(addresses)}), refused: "
            f"allow it in {setting}"
        )


@dataclass(frozen=True, slots=True)
class InternalHosts:
    """The mail servers that may be at an internal address."""

    setting: str
    """What an administrator changes to allow another, as errors name it."""
    names: frozenset[str] = frozenset()
    """Host names, in lower case: allowed whatever they resolve to."""
    networks: tuple[IpNetwork, ...] = ()

    def allows(self, host: str, address: IpAddress) -> bool:
        """Whether `host` may be reached at `address`: a public one, or one listed here."""
        if host.lower().removesuffix(".") in self.names:
            return True
        plain = _plain(address)
        return is_public_address(plain) or any(
            each in network for network in self.networks for each in (address, plain)
        )


def _plain(address: IpAddress) -> IpAddress:
    """The IPv4 address a mapped or NAT64 one reaches; any other as it is."""
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return address.ipv4_mapped
        if address in _NAT64:
            return ipaddress.IPv4Address(int(address) & 0xFFFFFFFF)
    return address


def connect(
    host: str, port: int, timeout: float | None, internal: InternalHosts | None
) -> socket.socket:
    """A TCP connection to `host`, each of its addresses tried in turn for `timeout` seconds.

    With `internal`, only the addresses it allows are tried, and `InternalAddressError` is raised
    when there is none; without it, any is (the accounts are the host's own).
    """
    if internal is None:
        return socket.create_connection((host, port), timeout)
    found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    refused: list[str] = []
    failure: OSError | None = None
    for family, kind, protocol, _name, target in found:
        text = str(target[0])
        if not internal.allows(host, ipaddress.ip_address(text.partition("%")[0])):
            refused.append(text)
            continue
        try:
            return _connected(family, kind, protocol, target, timeout)
        except OSError as error:
            failure = error
    if failure is None:
        if not refused:
            raise OSError(f"{host} has no address")
        raise InternalAddressError(host, port, refused, internal.setting)
    if refused:
        _log.warning(
            "mail_address_skipped",
            extra={
                "event": "mail_address_skipped",
                "error": str(InternalAddressError(host, port, refused, internal.setting)),
            },
        )
    raise failure


def _connected(
    family: int, kind: int, protocol: int, target: tuple[object, ...], timeout: float | None
) -> socket.socket:
    sock = socket.socket(family, kind, protocol)
    try:
        sock.settimeout(timeout)
        sock.connect(target)
    except BaseException:
        with suppress(OSError):
            sock.close()
        raise
    return sock
