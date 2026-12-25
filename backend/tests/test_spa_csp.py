"""The SPA's own CSP, which nginx sends (``web/nginx-default.conf``), and the HTML view."""

from __future__ import annotations

import base64
import hashlib
import re
from pathlib import Path

from mailroom.api.routes.mail.read import HEIGHT_SCRIPT, IMAGE_SCRIPT

NGINX = Path(__file__).resolve().parents[2] / "web" / "nginx-default.conf"


def test_the_spa_runs_the_scripts_of_a_kept_html_view() -> None:
    """Offline, the app shows a kept HTML document in a sandboxed ``srcdoc`` frame, which the
    SPA's own policy governs: every one of nginx's policies admits ``HEIGHT_SCRIPT`` and
    ``IMAGE_SCRIPT`` by their hashes, and no other inline script."""
    height, image = (
        base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        for script in (HEIGHT_SCRIPT, IMAGE_SCRIPT)
    )
    policies = re.findall(r'Content-Security-Policy "([^"]+)"', NGINX.read_text())
    assert policies
    for policy in policies:
        assert f"script-src 'self' 'sha256-{height}' 'sha256-{image}';" in policy
        script_src = policy.split("script-src", 1)[1].split(";", 1)[0]
        assert "'unsafe-inline'" not in script_src
