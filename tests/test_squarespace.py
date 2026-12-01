#!/usr/bin/env python3
"""Squarespace source-reached follows the event parse (#04).

A listing that returns event URLs is not a reached source on its own: the
?format=ical pages are where the events live. When every one of them fails the
Source is unreachable, so the run must fail and leave no calendar to record.
A listing with no event links at all is a quiet Source, not an outage: it
writes an empty calendar.
"""

import sys
from pathlib import Path

import pytest
import requests

# Add project root to path so scraper imports resolve
sys.path.insert(0, str(Path(__file__).parent.parent))

import scrapers.squarespace as sq
from scrapers.squarespace import SquarespaceScraper
from tests.helpers import make_ics, make_vevent

LISTING_URL = "https://example.org/events"
LISTING = '<a href="/events/spring-show">Spring Show</a>'
GOOD_ICS = make_ics(
    make_vevent(
        "Spring Show",
        "DTSTART:20270115T190000Z",
        "DTEND:20270115T210000Z",
        "spring-show@example.org",
    )
)


class _FakeResponse:
    def __init__(self, body: str):
        self.text = body
        self.content = body.encode("utf-8")

    def raise_for_status(self):
        pass


def _serve(monkeypatch, listing: str, ical) -> None:
    """Serve the listing, and either one body or a per-URL callable for iCal."""

    def fake_get(url, **_kwargs):
        if url == LISTING_URL:
            return _FakeResponse(listing)
        if callable(ical):
            return ical(url)
        return _FakeResponse(ical)

    monkeypatch.setattr(sq.requests, "get", fake_get)
    monkeypatch.setattr(sq.time, "sleep", lambda _seconds: None)


def test_listing_returning_urls_whose_pages_all_fail_fails_the_run(tmp_path, monkeypatch):
    def fail(_url):
        raise requests.HTTPError("503 Service Unavailable")

    _serve(monkeypatch, LISTING, fail)
    out = tmp_path / "squarespace.ics"

    with pytest.raises(RuntimeError, match="event page"):
        SquarespaceScraper(LISTING_URL, "Example Org").run(str(out))

    assert not out.exists()


def test_listing_without_event_links_is_a_quiet_source(tmp_path, monkeypatch):
    """A listing that parses but lists no events is legitimately quiet, not an outage."""
    _serve(
        monkeypatch,
        "<html><body><h1>Upcoming Events</h1><p>Nothing scheduled.</p></body></html>",
        GOOD_ICS,
    )
    out = tmp_path / "squarespace.ics"

    SquarespaceScraper(LISTING_URL, "Example Org").run(str(out))

    ics = out.read_text()
    assert "BEGIN:VCALENDAR" in ics
    assert "VEVENT" not in ics


def test_a_parsed_event_page_is_written(tmp_path, monkeypatch):
    _serve(monkeypatch, LISTING, GOOD_ICS)
    out = tmp_path / "squarespace.ics"

    SquarespaceScraper(LISTING_URL, "Example Org").run(str(out))

    assert "Spring Show" in out.read_text()
