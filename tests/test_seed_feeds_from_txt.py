#!/usr/bin/env python3
"""The fork-onboarding seeder must read the exported "# Name | fallback URL"
metadata without folding the fallback URL into the name."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import seed_feeds_from_txt as seed


def test_exported_metadata_line_keeps_name_and_fallback(tmp_path):
    feeds_file = tmp_path / "feeds.txt"
    feeds_file.write_text(
        "# --- Live feeds ---\n"
        "# No own URLs | https://example.invalid/calendar\n"
        "https://example.invalid/events.ics\n"
        "# Plain\n"
        "https://example.invalid/plain.ics\n"
    )

    assert seed.parse_feeds_txt(feeds_file) == [
        {
            "name": "No own URLs",
            "url": "https://example.invalid/events.ics",
            "feed_type": "ics_url",
            "fallback_url": "https://example.invalid/calendar",
            "scraper_cmd": None,
        },
        {
            "name": "Plain",
            "url": "https://example.invalid/plain.ics",
            "feed_type": "ics_url",
            "fallback_url": None,
            "scraper_cmd": None,
        },
    ]
