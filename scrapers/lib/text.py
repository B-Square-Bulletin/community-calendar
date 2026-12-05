"""Canonical text cleaning shared by the pipeline and the scraper UID.

The stored event title and location are cleaned at the ICS-to-JSON boundary.
The fallback UID hashes them, so both paths must clean them the same way or a
re-keyed row would not match the next build's key. The confidence route reads
the same cleaned fields, so it sees exactly what the reader sees.
"""

import re
from html import unescape


def strip_html_tags(text: str) -> str:
    """Remove HTML tags from text, preserving the text content."""
    if not text or "<" not in text:
        return text
    return re.sub(r"<[^>]+>", "", text)


def clean_text(raw: str | None) -> str:
    """Canonical text cleaning: HTML-unescape, then strip tags."""
    return strip_html_tags(unescape(raw or ""))
