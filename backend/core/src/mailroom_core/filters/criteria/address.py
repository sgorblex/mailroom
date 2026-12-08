"""Address-based email filtering criteria (From, To, CC, BCC)."""

from typing import TYPE_CHECKING

from mailroom_core.filters.criteria.criterion import Criterion
from mailroom_core.filters.pattern import Pattern
from mailroom_core.filters.query import All, IMAPQuery, Q
from mailroom_core.filters.spec.nodes import STRINGS, codecs
from mailroom_core.render import ascii_host

if TYPE_CHECKING:
    from mailroom_core.filters.message import Message
    from mailroom_core.mail import ParsedMessage


def _extract_emails(msg: ParsedMessage, field: str) -> list[tuple[str, str]]:
    """The (name, address) pairs of a message field, empty strings for what a mailbox lacks.

    Args:
        msg: Parsed email message.
        field: Field name ('sender', 'to', 'cc', 'bcc').

    Returns:
        List of (name, email) tuples.

    """
    return [(a.name or "", a.address or "") for a in getattr(msg, field)]


def _contains_address(msg: ParsedMessage, field: str, part: str) -> bool:
    """Whether one of the field's addresses contains `part`, in any case as the server's search."""
    wanted = part.casefold()
    return any(wanted in email.casefold() for _, email in _extract_emails(msg, field))


def _has_address(msg: ParsedMessage, field: str, addr: str) -> bool:
    """Whether one of the field's addresses is `addr`, in any case.

    The server's search on the field is a case-insensitive substring match, so it only narrows
    the candidates (`ana@x.org` is in `banana@x.org`); this is the exact check.
    """
    wanted = addr.casefold()
    return any(wanted == email.casefold() for _, email in _extract_emails(msg, field))


MAX_SENDERS = 2000
"""Most addresses one `FromIsAny` holds."""

SEARCHED_SENDERS = 100
"""Most addresses `FromIsAny` asks the server's search for; a longer list reads every candidate,
so the search stays a short command."""


class FromIsAny(Criterion):
    """Matches messages from any of the given exact addresses, in any case (one filter for a list
    of senders, such as the spam filter's).

    Up to `SEARCHED_SENDERS` addresses are prefiltered by the server's FROM search, an OR of them
    nested evenly; a longer list has no prefilter, every candidate fetched.
    """

    spec_type = "from_is_any"
    spec_codecs = codecs(addrs=STRINGS)

    def __init__(self, addrs: list[str]) -> None:
        """Initialize a FromIsAny criterion.

        Args:
            addrs: The addresses, 1 to MAX_SENDERS, none empty.

        Raises:
            TypeError: addrs is not a list of strings.
            ValueError: addrs is empty, too long, or holds an empty address.

        """
        if not isinstance(addrs, list) or not all(isinstance(addr, str) for addr in addrs):
            raise TypeError("addrs must be a list of strings")
        if not 1 <= len(addrs) <= MAX_SENDERS:
            raise ValueError(f"addrs must hold 1 to {MAX_SENDERS} addresses, got {len(addrs)}")
        if any(not addr.strip() for addr in addrs):
            raise ValueError("addrs must not hold an empty address")
        self.addrs = list(addrs)
        wanted = {addr.casefold() for addr in addrs}

        def func(msg: Message) -> bool:
            senders = _extract_emails(msg.parsed, "sender")
            return any(email.casefold() in wanted for _, email in senders)

        # Searched as written, once per address in any case: casefolding can change an address's
        # text (``ß`` to ``ss``), which the server's FROM search would then not find.
        spelt = {addr.casefold(): addr for addr in reversed(addrs)}
        searched = sorted(spelt.values(), key=str.casefold)
        query = (
            _any_of([Q(("FROM", addr)) for addr in searched])
            if len(searched) <= SEARCHED_SENDERS
            else All
        )
        super().__init__(func, imap_query=query)


def _any_of(queries: list[IMAPQuery]) -> IMAPQuery:
    """The OR of ``queries`` (at least one), nested evenly, so its depth grows as their log."""
    if len(queries) == 1:
        return queries[0]
    middle = len(queries) // 2
    return _any_of(queries[:middle]) | _any_of(queries[middle:])


class FromContains(Criterion):
    """Matches messages from addresses containing the given string."""

    spec_type = "from_contains"

    def __init__(self, addr: str) -> None:
        """Initialize a FromContains criterion.

        Args:
            addr: String to search for in sender addresses.

        """

        def func(msg: Message) -> bool:
            return _contains_address(msg.parsed, "sender", addr)

        super().__init__(func, Q(("FROM", addr)), is_efficient=True)


class FromIs(Criterion):
    """Matches messages from the exact email address."""

    spec_type = "from_is"

    def __init__(self, addr: str) -> None:
        """Initialize a FromIs criterion.

        Args:
            addr: Exact email address to match.

        """

        def func(msg: Message) -> bool:
            return _has_address(msg.parsed, "sender", addr)

        super().__init__(func, imap_query=Q(("FROM", addr)))


def _domain(address: str) -> str | None:
    """An address's domain, as `ascii_host` gives it; None without a local part or a host."""
    local, at, domain = address.rpartition("@")
    return ascii_host(domain) if at and local and domain else None


class FromDomain(Criterion):
    """Matches messages from an address at the given domain, compared in IDNA form
    (`render.hosts.ascii_host`: in any case, a Unicode name matching its `xn--` one). A
    subdomain matches only with `incl_subdomains`.

    A plain ASCII domain is prefiltered by the server's FROM search for ``@domain`` (``domain``
    with subdomains), which does not fold Unicode forms: an address that writes it in other
    characters (fullwidth letters, say) is not found. A domain in Unicode or `xn--` form has no
    prefilter, every candidate fetched.
    """

    spec_type = "from_domain"

    def __init__(self, domain: str, incl_subdomains: bool = False) -> None:
        """Initialize a FromDomain criterion.

        Args:
            domain: The domain, without the ``@``.
            incl_subdomains: Whether its subdomains match too (default: False).

        Raises:
            TypeError: domain is not a string.
            ValueError: domain is no host name.

        """
        if not isinstance(domain, str):
            raise TypeError(f"domain must be a string, got {type(domain).__name__}")
        wanted = ascii_host(domain.strip())
        if wanted is None or ":" in wanted or "." not in wanted:
            raise ValueError(f"not a domain: {domain!r}")

        def func(msg: Message) -> bool:
            for _, email in _extract_emails(msg.parsed, "sender"):
                host = _domain(email)
                if host == wanted or (
                    incl_subdomains and host is not None and host.endswith(f".{wanted}")
                ):
                    return True
            return False

        plain = domain.isascii() and "xn--" not in wanted
        query = Q(("FROM", wanted if incl_subdomains else f"@{wanted}")) if plain else All
        super().__init__(func, imap_query=query)


class FromMatches(Criterion):
    """Matches messages from addresses matching the regex pattern."""

    spec_type = "from_matches"

    def __init__(self, pattern: str) -> None:
        """Initialize a FromMatches criterion.

        Args:
            pattern: Regular expression pattern to match against email addresses.

        """
        compiled = Pattern(pattern)

        def func(msg: Message) -> bool:
            return any(
                compiled.fullmatch(email) for name, email in _extract_emails(msg.parsed, "sender")
            )

        super().__init__(func)


class FromMatchesName(Criterion):
    """Matches messages from sender names matching the regex pattern."""

    spec_type = "from_matches_name"

    def __init__(self, pattern: str) -> None:
        """Initialize a FromMatchesName criterion.

        Args:
            pattern: Regular expression pattern to match against sender names.

        """
        compiled = Pattern(pattern)

        def func(msg: Message) -> bool:
            return any(
                compiled.fullmatch(name) for name, email in _extract_emails(msg.parsed, "sender")
            )

        super().__init__(func)


class ToContains(Criterion):
    """Matches messages to addresses containing the given string.

    Can optionally include CC and BCC fields in the match.
    """

    spec_type = "to_contains"

    def __init__(self, addr: str, incl_cc: bool = False, incl_bcc: bool = False) -> None:
        """Initialize a ToContains criterion.

        Args:
            addr: String to search for in recipient addresses.
            incl_cc: Whether to also check CC field (default: False).
            incl_bcc: Whether to also check BCC field (default: False).

        """

        def func(msg: Message) -> bool:
            return _contains_address(msg.parsed, "to", addr)

        criterion = Criterion(func, Q(("TO", addr)), is_efficient=True)
        if incl_cc:
            criterion |= CcContains(addr)
        if incl_bcc:
            criterion |= BccContains(addr)
        super().__init__(criterion.func, criterion.imap_query, criterion.is_efficient)


class ToIs(Criterion):
    """Matches messages to the exact email address.

    Can optionally include CC and BCC fields in the match.
    """

    spec_type = "to_is"

    def __init__(self, addr: str, incl_cc: bool = False, incl_bcc: bool = False) -> None:
        """Initialize a ToIs criterion.

        Args:
            addr: Exact email address to match.
            incl_cc: Whether to also check CC field (default: False).
            incl_bcc: Whether to also check BCC field (default: False).

        """

        def func(msg: Message) -> bool:
            return _has_address(msg.parsed, "to", addr)

        criterion = Criterion(func, imap_query=Q(("TO", addr)))
        if incl_cc:
            criterion |= CcIs(addr)
        if incl_bcc:
            criterion |= BccIs(addr)
        super().__init__(criterion.func, criterion.imap_query, criterion.is_efficient)


class CcContains(Criterion):
    """Matches messages CC'd to addresses containing the given string."""

    spec_type = "cc_contains"

    def __init__(self, addr: str) -> None:
        """Initialize a CcContains criterion.

        Args:
            addr: String to search for in CC addresses.

        """

        def func(msg: Message) -> bool:
            return _contains_address(msg.parsed, "cc", addr)

        super().__init__(func, Q(("CC", addr)), is_efficient=True)


class CcIs(Criterion):
    """Matches messages CC'd to the exact email address."""

    spec_type = "cc_is"

    def __init__(self, addr: str) -> None:
        """Initialize a CcIs criterion.

        Args:
            addr: Exact email address to match.

        """

        def func(msg: Message) -> bool:
            return _has_address(msg.parsed, "cc", addr)

        super().__init__(func, imap_query=Q(("CC", addr)))


class CcMatches(Criterion):
    """Matches messages CC'd to addresses matching the regex pattern."""

    spec_type = "cc_matches"

    def __init__(self, pattern: str) -> None:
        """Initialize a CcMatches criterion.

        Args:
            pattern: Regular expression pattern to match against CC addresses.

        """
        compiled = Pattern(pattern)

        def func(msg: Message) -> bool:
            return any(
                compiled.fullmatch(email) for name, email in _extract_emails(msg.parsed, "cc")
            )

        super().__init__(func)


class BccContains(Criterion):
    """Matches messages BCC'd to addresses containing the given string."""

    spec_type = "bcc_contains"

    def __init__(self, addr: str) -> None:
        """Initialize a BccContains criterion.

        Args:
            addr: String to search for in BCC addresses.

        """

        def func(msg: Message) -> bool:
            return _contains_address(msg.parsed, "bcc", addr)

        super().__init__(func, Q(("BCC", addr)), is_efficient=True)


class BccIs(Criterion):
    """Matches messages BCC'd to the exact email address."""

    spec_type = "bcc_is"

    def __init__(self, addr: str) -> None:
        """Initialize a BccIs criterion.

        Args:
            addr: Exact email address to match.

        """

        def func(msg: Message) -> bool:
            return _has_address(msg.parsed, "bcc", addr)

        super().__init__(func, imap_query=Q(("BCC", addr)))


class BccMatches(Criterion):
    """Matches messages BCC'd to addresses matching the regex pattern."""

    spec_type = "bcc_matches"

    def __init__(self, pattern: str) -> None:
        """Initialize a BccMatches criterion.

        Args:
            pattern: Regular expression pattern to match against BCC addresses.

        """
        compiled = Pattern(pattern)

        def func(msg: Message) -> bool:
            return any(
                compiled.fullmatch(email) for name, email in _extract_emails(msg.parsed, "bcc")
            )

        super().__init__(func)


class ToMatches(Criterion):
    """Matches messages to addresses matching the regex pattern.

    Can optionally include CC and BCC fields in the match.
    """

    spec_type = "to_matches"

    def __init__(self, pattern: str, incl_cc: bool = False, incl_bcc: bool = False) -> None:
        """Initialize a ToMatches criterion.

        Args:
            pattern: Regular expression pattern to match against email addresses.
            incl_cc: Whether to also check CC field (default: False).
            incl_bcc: Whether to also check BCC field (default: False).

        """
        compiled = Pattern(pattern)

        def func(msg: Message) -> bool:
            return any(
                compiled.fullmatch(email) for name, email in _extract_emails(msg.parsed, "to")
            )

        criterion = Criterion(func)
        if incl_cc:
            criterion |= CcMatches(pattern)
        if incl_bcc:
            criterion |= BccMatches(pattern)
        super().__init__(criterion.func, criterion.imap_query)
