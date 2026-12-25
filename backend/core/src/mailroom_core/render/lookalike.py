"""Whether a sender's domain is made to look like another one (`lookalike`): `paypa1.com`,
`rnicrosoft.com`, `facebook.com` with a Cyrillic a, `paypal.com.evil.example`.

A domain is compared by its skeletons: accents dropped and look-alike characters (`_LETTERS`,
`_PLAIN`, `_READINGS`) read as the letters they resemble. It imitates a domain it shares one
with, itself or as a subdomain, or one written whole before the end of it. It is set against
`SITES` (`known_sites.txt`, kept by hand) and the domains the caller knows.

Limits: a known name with a letter missing or words added (`gogle.com`, `paypal-help.com`) is not
caught, nor is a site in neither list, unless one word of the domain mixes Latin letters with
another alphabet's. With no public-suffix list, a known domain followed by a country alone
(`amazon.com.au`) is taken for the site's own. Dropping accents tells `müller.de` from `muller.de`
only as an imitation of it, though both may be real."""

import unicodedata
from dataclasses import dataclass
from functools import cache, lru_cache
from importlib.resources import files
from typing import TYPE_CHECKING, Final

import idna

from mailroom_core.render.hosts import ascii_host

if TYPE_CHECKING:
    from collections.abc import Sequence

SITES: Final = tuple(
    site
    for line in files(__package__).joinpath("known_sites.txt").read_text("ascii").splitlines()
    if not line.startswith("#")
    for site in line.split()
)
"""Well-known sites that lookalike domains imitate."""

_LETTERS: Final = str.maketrans(
    {
        # Cyrillic
        "а": "a", "в": "b", "ь": "b", "с": "c", "ԁ": "d", "е": "e", "ҽ": "e", "г": "r", "һ": "h",
        "н": "h", "і": "i", "ј": "j", "к": "k", "ӏ": "l", "м": "m", "п": "n", "о": "o", "р": "p",
        "ԛ": "q", "ѕ": "s", "т": "t", "ѵ": "v", "ԝ": "w", "ѡ": "w", "х": "x", "у": "y", "ү": "y",
        # Greek
        "α": "a", "ϲ": "c", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p",
        "σ": "o", "τ": "t", "υ": "u", "χ": "x", "γ": "y", "ω": "w",
        # Armenian
        "ց": "g", "հ": "h", "յ": "j", "ո": "n", "օ": "o", "ս": "u", "ք": "p", "զ": "q",
        # Latin letters an accent's removal leaves as they are
        "ɑ": "a", "ƅ": "b", "đ": "d", "ɡ": "g", "ħ": "h", "ı": "i", "ɩ": "i", "ł": "l", "ŋ": "n",
        "ø": "o", "ŧ": "t", "ʋ": "v",
        # Latin small capitals
        "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j",
        "ᴋ": "k", "ʟ": "l", "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ʀ": "r", "ꜱ": "s", "ᴛ": "t",
        "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
    }
)  # fmt: skip
_PLAIN: Final = str.maketrans("01", "ol")
_ONE_READING: Final = (("rn", "m"), ("vv", "w"), ("i", "l"))
_READINGS: Final = ((("cl", "d"), *_ONE_READING), _ONE_READING)
"""Two ways to read a name: `cl` as `d` (`clhl` is `dhl`), or as itself, which `ci` may stand for
(`icioud`)."""
_IMITATING_SCRIPTS: Final = frozenset({"CYRILLIC", "GREEK", "ARMENIAN", "CHEROKEE"})
"""Alphabets with letters that look Latin, which no word mixes with it."""
_NAME_LENGTH: Final = 6
"""A site's name this long is told under any top-level domain (`paypa1.net`); a shorter one, too
near to other names (`appie.nl`), only with its own."""
_SHORT_NAME: Final = 4
"""A name shorter than this is told only by letters outside ASCII: `lng.com` is not `ing.com`'s
imitation, only another short name."""
_MAX_KNOWN: Final = 4096


@dataclass(frozen=True, slots=True)
class Lookalike:
    """A sender's domain that looks like another one."""

    domain: str
    """The real domain, in IDNA form."""
    imitates: str | None
    """The domain it looks like, in IDNA form; None when a word of it mixes alphabets as such
    domains do, and it is like none that is known."""


def lookalike(address: str | None, known: Sequence[str] = ()) -> Lookalike | None:
    """What `address`'s domain looks like, None when nothing or when it is `SITES`' own.
    `known`: other domains it may imitate, the longest known first: `address`'s own domain among
    them is only set against those before it, so that writing to a lookalike does not clear it,
    and does not turn the warning on the real one."""
    host = ascii_host(unicodedata.normalize("NFKC", (address or "").strip().rpartition("@")[2]))
    if host is None or any(_within(host, site) for site in SITES):
        return None
    earlier: list[str] = []
    for domain in known:
        other = _known_host(domain)
        if other is None or "." not in other:
            continue
        if _within(host, other):
            break
        earlier.append(other)
    for other in (*SITES, *earlier):
        if _imitates(host, other):
            return Lookalike(host, other)
    labels = [_unicode(label) for label in host.split(".")]
    for label in labels[:-1]:
        for site in filter(None, map(_site_names().get, _skeleton(label))):
            name = site.partition(".")[0]
            # `über.de` is a German word, `мета.рф` a Russian one.
            foreign = _imitating(label) and labels[-1].isascii()
            if label != name and (len(name) >= _NAME_LENGTH or foreign):
                return Lookalike(host, site)
    return Lookalike(host, None) if any(map(_mixes_alphabets, labels)) else None


def _within(host: str, domain: str) -> bool:
    return host == domain or host.endswith(f".{domain}")


@lru_cache(maxsize=_MAX_KNOWN)
def _known_host(domain: str) -> str | None:
    return ascii_host(domain)


def _imitates(host: str, domain: str) -> bool:
    """`host` ends in a domain that looks like `domain`, or holds one before its end."""
    pairs = list(zip(_skeletons(host), _skeletons(domain), strict=True))
    # The top-level domains are compared as they are: `.lt` is Lithuania's, not `.it`'s lookalike.
    if (
        host.rpartition(".")[2] == domain.rpartition(".")[2]
        and any(_within(name, like) for name, like in pairs)
        and (len(domain.partition(".")[0]) >= _SHORT_NAME or not _unicode_host(host).isascii())
    ):
        return True
    if not any(f".{like}." in f".{name}" or f".{like}-" in f".{name}" for name, like in pairs):
        return False
    # `amazon.com.au`: the site's own name in a country.
    return not (host[-3] == "." and _within(host[:-3], domain))


@lru_cache(maxsize=_MAX_KNOWN)
def _skeletons(host: str) -> tuple[str, ...]:
    """`host`'s skeleton by each of `_READINGS`."""
    labels = [_skeleton(_unicode(label)) for label in host.split(".")]
    return tuple(".".join(reading) for reading in zip(*labels, strict=True))


@cache
def _site_names() -> dict[str, str]:
    """The skeletons of the sites' names, each with the first site of that name."""
    return {
        skeleton: site for site in reversed(SITES) for skeleton in _skeleton(site.partition(".")[0])
    }


def _unicode_host(host: str) -> str:
    return ".".join(map(_unicode, host.split(".")))


def _unicode(label: str) -> str:
    if not label.startswith("xn--"):
        return label
    try:
        return idna.decode(label)
    except idna.IDNAError, UnicodeError:
        return label


def _skeleton(label: str) -> tuple[str, ...]:
    """What `label` looks like, by each of `_READINGS`."""
    plain = "".join(
        char for char in unicodedata.normalize("NFD", label) if not unicodedata.combining(char)
    )
    text = plain.translate(_LETTERS).translate(_PLAIN)
    return tuple(_read(text, pairs) for pairs in _READINGS)


def _read(text: str, pairs: tuple[tuple[str, str], ...]) -> str:
    for pair, letter in pairs:
        text = text.replace(pair, letter)
    return text


def _scripts(text: str) -> set[str]:
    return {unicodedata.name(char, "").partition(" ")[0] for char in text if char.isalpha()}


def _imitating(label: str) -> bool:
    return not _scripts(label).isdisjoint(_IMITATING_SCRIPTS)


def _mixes_alphabets(label: str) -> bool:
    """Whether a word of `label` does: `web-студия` is two words, each of one alphabet."""
    return any("LATIN" in _scripts(word) and _imitating(word) for word in label.split("-"))
