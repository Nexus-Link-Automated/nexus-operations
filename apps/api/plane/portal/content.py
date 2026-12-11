# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Text in and out of the portal.

Contacts write plain text: it is escaped and split into paragraphs, so nothing they send is ever markup. What staff
wrote in Plane's editor reaches the portal through `portal_html`, which keeps basic formatting and links and drops
everything else: mentions (they name staff and carry user ids), images and files (their URLs need a Plane
session), embeds, classes and styles.
"""

import html
import re

import nh3

MAX_TITLE = 255
MAX_TEXT = 20_000

_ALLOWED_TAGS = {
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "code",
    "pre",
    "blockquote",
    "ul",
    "ol",
    "li",
    "a",
    "h1",
    "h2",
    "h3",
    "h4",
    "hr",
}
_BLANK_LINES = re.compile(r"\n\s*\n+")


def text_to_html(text: str) -> str:
    """Plain text as HTML: blank lines split paragraphs, single newlines become <br>. Everything is escaped."""
    text = (text or "").replace("\r\n", "\n").strip()
    if not text:
        return "<p></p>"
    paragraphs = [part.strip("\n") for part in _BLANK_LINES.split(text)]
    return "".join(f"<p>{html.escape(part).replace(chr(10), '<br>')}</p>" for part in paragraphs if part)


def portal_html(value: str) -> str:
    """Staff-written HTML, reduced to what a customer may see."""
    return nh3.clean(
        value or "",
        tags=_ALLOWED_TAGS,
        clean_content_tags={"script", "style", "mention-component", "image-component", "img"},
        attributes={"a": {"href"}},
        url_schemes={"http", "https", "mailto"},
        link_rel="noopener noreferrer nofollow",
        strip_comments=True,
    )


def preview(value: str, limit: int = 280) -> str:
    """A short plain-text preview of some HTML, for emails."""
    text = nh3.clean(value or "", tags=set())
    text = html.unescape(re.sub(r"\s+", " ", text)).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
