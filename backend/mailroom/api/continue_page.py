"""The page a provider's callback answers with to go on within this site."""

from __future__ import annotations

import html

from fastapi.responses import HTMLResponse


def continue_to(location: str) -> HTMLResponse:
    """A page that goes on to ``location``, a safe path, by itself. A callback from a provider
    answers with it rather than a redirect: the browser then reaches ``location`` from this site,
    not at the end of a chain through the provider, so the ``SameSite=Strict`` session cookie goes
    along (browsers withhold it from such a chain, and Firefox and Safari from its first page)."""
    target = html.escape(location, quote=True)
    page = (
        '<!doctype html><html><head><meta charset="utf-8">'
        f'<meta http-equiv="refresh" content="0;url={target}"><title>Mailroom</title></head>'
        f'<body><a href="{target}">Continue</a></body></html>'
    )
    return HTMLResponse(
        page,
        headers={
            "Cache-Control": "no-store",
            # The callback's address carries the provider's code and state.
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'",
        },
    )
