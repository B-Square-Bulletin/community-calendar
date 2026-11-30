#!/usr/bin/env python3
"""Tests for the ICS base scraper's multi-feed failure semantics.

A Source that wraps several ICS URLs publishes all of them or fails: one
missing sub-feed is a failed Source, not a smaller calendar, because the sweep
would delete the missing half. A genuinely quiet Source (every feed a valid
calendar with no events) stays quiet and sweepable.
"""

import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

# Add project root and scripts to path so scraper and helper imports resolve
sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import scrapers.lib.ics as ics
from scrapers.lib.ics import IcsScraper
from scripts.ran_sources import CALENDAR, record_ran
from tests.helpers import make_ics, make_vevent

FEED_A = "https://events.example.com/a.ics"
FEED_B = "https://events.example.com/b.ics"
FEED_C = "https://events.example.com/c.ics"


class _Response:
    """Minimal stand-in for a requests response."""

    def __init__(self, text: str, status_code: int = 200):
        self.text = text
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise ics.requests.HTTPError(f"{self.status_code} Error")


def _serve(monkeypatch, feed_bodies: dict[str, str | int]) -> None:
    """Serve each URL a body, or an HTTP error when the value is an int status."""

    def fake_get(url, headers=None, timeout=None):
        body = feed_bodies[url]
        if isinstance(body, int):
            return _Response("", body)
        return _Response(body)

    monkeypatch.setattr(ics.requests, "get", fake_get)


def _events_ics() -> str:
    start = datetime.now(UTC) + timedelta(days=7)
    end = start + timedelta(hours=2)
    event = make_vevent(
        "Feed Event",
        f"DTSTART:{start:%Y%m%dT%H%M%S}Z",
        f"DTEND:{end:%Y%m%dT%H%M%S}Z",
        "feed-event@example.com",
    )
    return make_ics(event)


def _quiet_ics() -> str:
    return make_ics("")


class _MultiFeedScraper(IcsScraper):
    name = "Test Multi Feed"
    domain = "example.com"
    timezone = "America/Los_Angeles"

    def __init__(self, urls):
        super().__init__()
        self._urls = urls

    def get_ics_urls(self):
        return self._urls


class TestMultiFeedFailure:
    """One failing URL fails the whole Source and writes no calendar."""

    def test_one_missing_feed_fails_the_source(self, monkeypatch, tmp_path):
        _serve(monkeypatch, {FEED_A: _events_ics(), FEED_B: 404, FEED_C: _events_ics()})
        out = tmp_path / "cal.ics"

        with pytest.raises(RuntimeError):
            _MultiFeedScraper([FEED_A, FEED_B, FEED_C]).run(str(out))

        assert not out.exists()
        assert not (tmp_path / "ran_sources.txt").exists()

    def test_one_working_feed_and_one_failing_fails(self, monkeypatch, tmp_path):
        """A partial payload is not the Source's calendar."""
        _serve(monkeypatch, {FEED_A: _events_ics(), FEED_B: 500})
        out = tmp_path / "cal.ics"

        with pytest.raises(RuntimeError):
            _MultiFeedScraper([FEED_A, FEED_B]).run(str(out))

        assert not out.exists()
        assert not (tmp_path / "ran_sources.txt").exists()


class TestAllFeedsQuiet:
    """Every URL parsed with no events is a quiet Source, still sweepable."""

    def test_all_empty_feeds_write_a_quiet_calendar_and_manifest(self, monkeypatch, tmp_path):
        _serve(monkeypatch, {FEED_A: _quiet_ics(), FEED_B: _quiet_ics(), FEED_C: _quiet_ics()})
        out = tmp_path / "cal.ics"

        _MultiFeedScraper([FEED_A, FEED_B, FEED_C]).run(str(out))

        assert "BEGIN:VCALENDAR" in out.read_text()
        assert "VEVENT" not in out.read_text()
        assert record_ran(out).kind == CALENDAR
        assert (tmp_path / "ran_sources.txt").read_text() == "cal\n"


class TestNoUrls:
    """A Source with no configured feed cannot be a quiet Source."""

    def test_no_urls_is_a_failure(self, tmp_path):
        out = tmp_path / "cal.ics"

        with pytest.raises(RuntimeError):
            _MultiFeedScraper([]).run(str(out))

        assert not out.exists()
        assert not (tmp_path / "ran_sources.txt").exists()
