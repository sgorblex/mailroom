"""Which addresses mail connections may reach: internal ones only where the host allows them."""

from mailroom_core.net.internal import (
    InternalAddressError,
    InternalHosts,
    IpAddress,
    connect,
    is_public_address,
)

__all__ = [
    "InternalAddressError",
    "InternalHosts",
    "IpAddress",
    "connect",
    "is_public_address",
]
