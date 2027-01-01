"""Mail rendered for a reader: bodies and headers as compact text for the model, the
untrusted-content envelope, sanitised HTML for the Mailroom app's message view, the owner's HTML
sanitised to send, and what designed mail's checks read in HTML."""

from mailroom_core.render.body import RenderedBody, html_window, render_body
from mailroom_core.render.edits import (
    PieceNotOnceError,
    with_html_replaced,
    with_text_replaced,
)
from mailroom_core.render.envelope import untrusted
from mailroom_core.render.hosts import ascii_host
from mailroom_core.render.html import MAX_DEPTH, MAX_HTML_CHARS, HtmlText, html_to_text
from mailroom_core.render.html_checks import (
    HtmlImages,
    html_images,
    image_sources,
    loses_look,
    unsafe_parts,
    with_image_sources,
)
from mailroom_core.render.lookalike import Lookalike, lookalike
from mailroom_core.render.message import (
    Address,
    DateValue,
    HeaderView,
    ListItem,
    PartInfo,
    format_addresses,
    format_date,
    format_size,
    header_block,
    list_line,
)
from mailroom_core.render.outgoing_html import (
    SIGNATURE_MARK,
    InlineImage,
    OutgoingHtml,
    outgoing_html,
    with_signature_line,
)
from mailroom_core.render.quotes import (
    CUT_MARK,
    MARKER_LINE,
    QUOTE_END,
    QUOTE_START,
    Collapsed,
    Marker,
    Omitted,
    collapse_quotes,
    default_marker,
)
from mailroom_core.render.safe_html import RemoteImage, SafeHtml, safe_html
from mailroom_core.render.sanitize import CleanText, clean_header, clean_text, safe_cut
from mailroom_core.render.sender import sender_mismatch

__all__ = [
    "CUT_MARK",
    "MARKER_LINE",
    "MAX_DEPTH",
    "MAX_HTML_CHARS",
    "QUOTE_END",
    "QUOTE_START",
    "SIGNATURE_MARK",
    "Address",
    "CleanText",
    "Collapsed",
    "DateValue",
    "HeaderView",
    "HtmlImages",
    "HtmlText",
    "InlineImage",
    "ListItem",
    "Lookalike",
    "Marker",
    "Omitted",
    "OutgoingHtml",
    "PartInfo",
    "PieceNotOnceError",
    "RemoteImage",
    "RenderedBody",
    "SafeHtml",
    "ascii_host",
    "clean_header",
    "clean_text",
    "collapse_quotes",
    "default_marker",
    "format_addresses",
    "format_date",
    "format_size",
    "header_block",
    "html_images",
    "html_to_text",
    "html_window",
    "image_sources",
    "list_line",
    "lookalike",
    "loses_look",
    "outgoing_html",
    "render_body",
    "safe_cut",
    "safe_html",
    "sender_mismatch",
    "unsafe_parts",
    "untrusted",
    "with_html_replaced",
    "with_image_sources",
    "with_signature_line",
    "with_text_replaced",
]
