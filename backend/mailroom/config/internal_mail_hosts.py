"""``MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS``: the mail servers users' accounts may name although
they are at an internal address (loopback, private, link-local…). Without it any signed-in user
could have the server connect inside its own network.

Specification: ``docs/requirements/nonfunctional-requirements.md``, *Mail servers at internal
addresses*.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import re
from typing import Final

from mailroom_core.net import InternalHosts

logger = logging.getLogger(__name__)

INTERNAL_MAIL_HOSTS_ENV: Final = "MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS"
_LABEL = re.compile(r"(?!-)[a-z0-9_-]{1,63}(?<!-)")


def internal_mail_hosts() -> InternalHosts:
    """The setting's host names, IP addresses and networks (comma or space separated); an entry
    that is none of these is left out with a warning."""
    names: set[str] = set()
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for entry in os.environ.get(INTERNAL_MAIL_HOSTS_ENV, "").lower().replace(",", " ").split():
        try:
            networks.append(ipaddress.ip_network(entry))
        except ValueError:
            name = entry.removesuffix(".")
            if _is_host_name(name):
                names.add(name)
            else:
                logger.warning(
                    "%s: %r is not a host name, an IP address or a network, left out",
                    INTERNAL_MAIL_HOSTS_ENV,
                    entry,
                )
    return InternalHosts(INTERNAL_MAIL_HOSTS_ENV, frozenset(names), tuple(networks))


def _is_host_name(name: str) -> bool:
    labels = name.split(".")
    return (
        len(name) <= 253
        and not labels[-1].isdecimal()
        and all(_LABEL.fullmatch(label) for label in labels)
    )
