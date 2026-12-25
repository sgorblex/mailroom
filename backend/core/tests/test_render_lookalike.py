"""The sender-domain check (`render.lookalike`): a domain made to look like a well-known site's, or
like one the user knows."""

import pytest

from mailroom_core.render import Lookalike, ascii_host, lookalike
from mailroom_core.render.lookalike import SITES

CYRILLIC_A = chr(0x430)


@pytest.mark.parametrize(
    ("domain", "imitates"),
    [
        # Letters of other alphabets, in Unicode or IDNA form.
        (f"f{CYRILLIC_A}cebook.com", "facebook.com"),
        (ascii_host(f"f{CYRILLIC_A}cebook.com"), "facebook.com"),
        # The whole name in Cyrillic letters, under another top-level domain.
        ("".join(map(chr, (0x430, 0x440, 0x440, 0x4CF, 0x435))) + ".net", "apple.com"),
        ("faceböok.com", "facebook.com"),
        ("paypaı.com", "paypal.com"),
        # Plain characters that look alike.
        ("paypa1.com", "paypal.com"),
        ("PaypaI.com", "paypal.com"),
        ("mail.paypa1.com", "paypal.com"),
        ("rnicrosoft.com", "microsoft.com"),
        ("g00gle.com", "google.com"),
        ("linkedln.com", "linkedin.com"),
        # An `i` for an `l` after a `c`, though `cl` may also stand for `d`.
        ("icIoud.com", "icloud.com"),
        ("ic1oud.com", "icloud.com"),
        # A Latin small capital G.
        (f"{chr(0x262)}oogle.com", "google.com"),
        ("paypa1.net", "paypal.com"),
        ("rnicrosoft.co.uk", "microsoft.com"),
        # The real domain written whole before the end.
        ("paypal.com.evil.example", "paypal.com"),
        ("paypal.com-login.example", "paypal.com"),
        ("www.paypa1.com.evil.example", "paypal.com"),
        ("poste.it.evil.example", "poste.it"),
        ("ing.com.evil.example", "ing.com"),
    ],
)
def test_a_domain_like_a_known_sites_is_told(domain: str, imitates: str) -> None:
    assert lookalike(f"x@{domain}") == Lookalike(ascii_host(domain) or "", imitates)


@pytest.mark.parametrize(
    "address",
    [
        None,
        "",
        "not-an-address",
        "x@paypal.com",
        "x@mail.paypal.com",
        "x@example.org",
        # The site's name under a country's domain, or another site's own.
        "x@amazon.com.au",
        "x@mail.amazon.com.au",
        "x@paypal.de",
        # `.lt` is Lithuania's, not a lookalike of `.it`.
        "x@vinted.lt",
        # A short name is near too many others.
        "x@appie.nl",
        "x@lng.com",
        "x@aoi.com",
        # Words of their own languages.
        "x@über.de",
        "x@мета.рф",
        "x@web-студия.com",
        # Another word, or letters of one alphabet.
        "x@notfacebook.com",
        "x@paypal-help.com",
        "x@gogle.com",
        "x@münchen.de",
        "x@почта.рф",
        "x@日本語abc.jp",
    ],
)
def test_any_other_domain_is_not(address: str | None) -> None:
    assert lookalike(address) is None


def test_a_word_of_two_alphabets_is_told_without_a_known_site() -> None:
    found = lookalike(f"x@zy{CYRILLIC_A}bank.example")
    assert found is not None
    assert (found.domain.startswith("xn--"), found.imitates) == (True, None)


def test_the_callers_domains_count_in_the_order_they_became_known() -> None:
    assert lookalike("x@acrne.example") is None
    known = ("me.example", "acme.example")
    assert lookalike("x@acrne.example", known) == Lookalike("acrne.example", "acme.example")
    # Written to later: still told, and the real one is not.
    known = (*known, "acrne.example")
    assert lookalike("x@acrne.example", known) == Lookalike("acrne.example", "acme.example")
    assert lookalike("x@acme.example", known) is None
    assert lookalike("x@mail.acme.example", known) is None


def test_the_listed_sites_are_domains_unlike_each_other() -> None:
    assert len(set(SITES)) == len(SITES)
    assert [site for site in SITES if ascii_host(site) != site or "." not in site] == []
    for index, site in enumerate(SITES):
        others = (*SITES[:index], *SITES[index + 1 :])
        assert not any(site.endswith(f".{other}") for other in others)
