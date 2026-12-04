"""Port of `src/config/load.test.ts`: its `parseConfig` cases on accounts and limits alone, checked
as core checks stored settings (`core_settings_or_issues`). Each replaces only the first match, as
JavaScript's `String.replace` does.
"""

import re
import tomllib

import pytest
from pydantic import ValidationError

from mailroom_core.config import (
    ConfigError,
    CoreSettings,
    core_settings_or_issues,
    issues_text,
    time_zone_name,
)
from mailroom_core.testing.config import example_config_text

EXAMPLE = example_config_text()


def parse_core(text: str) -> CoreSettings:
    """The accounts and limits of a whole config file as settings: the example names its secrets
    by `secret_env`, which stored settings never hold."""
    raw = tomllib.loads(text)
    for account in raw.get("account", []):
        account.get("auth", {}).pop("secret_env", None)
    settings = core_settings_or_issues(
        {key: raw[key] for key in ("limits", "account") if key in raw}
    )
    if not isinstance(settings, CoreSettings):
        raise ConfigError(f"invalid settings:\n{issues_text(settings)}")
    return settings


def config_error(text: str) -> str:
    with pytest.raises(ConfigError) as error:
        parse_core(text)
    return str(error.value)


def test_makes_a_lone_identity_the_default_one() -> None:
    assert parse_core(EXAMPLE).account[1].identities[0].default is True


def test_freezes_the_result() -> None:
    settings = parse_core(EXAMPLE)
    with pytest.raises(ValidationError):
        settings.account[0].id = 3  # type: ignore[misc]
    assert isinstance(settings.account, tuple)
    assert isinstance(settings.account[0].identities, tuple)


def test_rejects_plaintext_tls_and_missing_endpoint_fields() -> None:
    assert "smtp.tls" in config_error(
        EXAMPLE.replace('port = 465, tls = "implicit"', 'port = 465, tls = "none"', 1)
    )
    assert "imap.port" in config_error(
        EXAMPLE.replace('port = 993, tls = "implicit" }', 'tls = "implicit" }', 1)
    )


def test_takes_a_time_zone_in_any_letter_case_and_gives_its_iana_name() -> None:
    assert time_zone_name("europe/rome") == "Europe/Rome"
    assert time_zone_name("utc") == "UTC"
    with pytest.raises(ConfigError, match=r"""^time zone 'Europe/Nowhere' must be an IANA"""):
        time_zone_name("Europe/Nowhere")


def test_words_an_empty_string_as_zod_does() -> None:
    assert (
        "✖ Too small: expected string to have >=1 characters\n  → at account[0].login"
        in config_error(EXAMPLE.replace('login      = "me@example.net"', 'login      = ""', 1))
    )


def test_rejects_an_identity_used_by_two_accounts() -> None:
    text = EXAMPLE.replace(
        'identities   = [{ address = "it@team.example" }]',
        'identities   = [{ address = "CLUB@example.net" }]',
        1,
    )
    assert 'club@example.net is already used by account "me@example.net"' in config_error(text)


def test_requires_exactly_one_default_among_several_identities() -> None:
    assert "exactly one identity must be marked default" in config_error(
        EXAMPLE.replace(", default = true }", " }", 1)
    )


def test_refuses_duplicate_account_ids_and_logins_that_differ_only_in_case() -> None:
    first = EXAMPLE.index("[[account]]")
    second = EXAMPLE[first : EXAMPLE.index("[[account]]", first + 1)]

    def with_copy(copy: str) -> str:
        return EXAMPLE.replace("# One connector URL", f"{copy}\n# One connector URL", 1)

    def one_identity(text: str) -> str:
        return re.sub(
            r"identities = \[[\s\S]*?\]\n",
            'identities = [{ address = "x@example.net" }]\n',
            text,
            count=1,
        )

    assert "duplicate account id 1" in config_error(with_copy(one_identity(second)))
    assert 'duplicate login "ME@example.net"' in config_error(
        with_copy(
            one_identity(
                second.replace("id         = 1", "id         = 3", 1).replace(
                    'login      = "me@example.net"', 'login      = "ME@example.net"', 1
                )
            )
        )
    )


def test_an_account_may_have_a_name_and_a_colour() -> None:
    unnamed = parse_core(EXAMPLE).account[0]
    assert (unnamed.name, unnamed.colour) == (None, None)
    text = EXAMPLE.replace("id         = 1", 'id         = 1\nname = "Casa"', 1)
    named = parse_core(text.replace("id         = 1", 'id         = 1\ncolour = "teal"', 1))
    assert (named.account[0].name, named.account[0].colour) == ("Casa", "teal")


@pytest.mark.parametrize(
    ("line", "path"),
    [
        ('name = ""', "name"),
        ('name = "   "', "name"),
        (f'name = "{"x" * 65}"', "name"),
        ('colour = "beige"', "colour"),
        ("colour = 3", "colour"),
    ],
)
def test_refuses_a_malformed_name_or_colour(line: str, path: str) -> None:
    error = config_error(EXAMPLE.replace("id         = 1", f"id         = 1\n{line}", 1))
    assert f"at account[0].{path}" in error


def test_an_account_may_name_its_authentication_server() -> None:
    assert parse_core(EXAMPLE).account[0].authserv_id is None
    text = EXAMPLE.replace("id         = 1", 'id         = 1\nauthserv_id = "mx.google.com"', 1)
    assert parse_core(text).account[0].authserv_id == "mx.google.com"


@pytest.mark.parametrize(
    "value",
    ['""', '"mx.example.org; spf=pass"', '"mx example"', '" mx.example.org"', '"mx.é.org"', "3"],
)
def test_refuses_a_malformed_authentication_server(value: str) -> None:
    error = config_error(
        EXAMPLE.replace("id         = 1", f"id         = 1\nauthserv_id = {value}", 1)
    )
    assert "at account[0].authserv_id" in error


def test_refuses_malformed_auto_approve_rules() -> None:
    assert "auto_approve" in config_error(
        EXAMPLE.replace('auto_approve = ["@team.example"]', 'auto_approve = ["team.example"]', 1)
    )


def test_an_account_signed_in_through_its_provider() -> None:
    signed_in = parse_core(
        EXAMPLE.replace('type = "password"', 'type = "xoauth2", provider = "google"', 1)
    )
    assert signed_in.account[0].auth.type == "xoauth2"
    assert "auth" in config_error(
        EXAMPLE.replace('type = "password"', 'type = "xoauth2", provider = "yahoo"', 1)
    )
    assert "auth" in config_error(EXAMPLE.replace('type = "password"', 'type = "xoauth2"', 1))
