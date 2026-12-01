#!/usr/bin/env python3
"""Tests for the TMBCC scraper against the 2026 static site (/events, /news)."""

import sys
from datetime import datetime, tzinfo
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

# Add project root and scrapers/ to path so scraper imports resolve
_proj_root = Path(__file__).parent.parent
sys.path.insert(0, str(_proj_root))
sys.path.insert(0, str(_proj_root / "scrapers"))

from lib.base import SourceNotReachedError  # noqa: E402

import scrapers.tmbcc as tmbcc  # noqa: E402
from scrapers.tmbcc import EVENTS_URL, NEWS_URL, TmbccScraper  # noqa: E402

TZ = ZoneInfo("America/Indiana/Indianapolis")
NOW = datetime(2026, 11, 30, 12, 0, tzinfo=TZ)
# A date where the news fixture still carries a future retreat.
RETREAT_NOW = datetime(2026, 6, 1, 12, 0, tzinfo=TZ)
FIXTURES = Path(__file__).parent / "fixtures" / "bloomington"


def _pages() -> dict[str, str]:
    return {
        EVENTS_URL: (FIXTURES / "tmbcc_events_page.html").read_text(),
        NEWS_URL: (FIXTURES / "tmbcc_news_page.html").read_text(),
    }


def _scraper(monkeypatch) -> TmbccScraper:
    pages = _pages()
    scraper = TmbccScraper()
    monkeypatch.setattr(scraper, "_fetch", lambda url: pages.get(url))
    return scraper


def _freeze_now(monkeypatch, when: datetime) -> None:
    """Pin the module clock; run() takes no now argument."""

    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> FrozenDatetime:
            return cls.fromtimestamp(when.timestamp(), tz)

    monkeypatch.setattr(tmbcc, "datetime", FrozenDatetime)


def test_coming_up_cards_become_events(monkeypatch):
    events = _scraper(monkeypatch).fetch_events(now=NOW)

    got = [
        (e["title"], e["dtstart"].strftime("%Y-%m-%d %H:%M"), e["dtend"].strftime("%H:%M"))
        for e in events
    ]
    assert got == [
        ("Ganden Ngamchoe: 108 butter lamps", "2026-12-03 10:00", "12:00"),
        ("Smoke offering for the Nobel Peace Prize day", "2026-12-10 09:00", "11:00"),
        # Year comes from the title; the card itself carries only day + month.
        ("Losar 2027, year of the Fire Sheep", "2027-02-07 09:00", "11:00"),
        # No year anywhere: next occurrence, not the one already past.
        ("Tibetan Uprising Day", "2027-03-10 09:00", "11:00"),
    ]
    assert [e["url"] for e in events] == [
        "https://tmbcc.org/events#ngamchoe",
        "https://tmbcc.org/events#nobel",
        "https://tmbcc.org/events#losar",
        "https://tmbcc.org/events#march10",
    ]


def test_news_announcement_with_future_retreat_dates(monkeypatch):
    # Announcement published May 11 for a September retreat: publish year is
    # the event year.
    events = _scraper(monkeypatch).fetch_events(now=datetime(2026, 6, 1, 12, 0, tzinfo=TZ))

    retreats = [e for e in events if "Vajrabhairava" in e["title"]]
    assert len(retreats) == 1
    assert retreats[0]["dtstart"].strftime("%Y-%m-%d %H:%M") == "2026-09-08 09:00"
    assert retreats[0]["dtend"].strftime("%Y-%m-%d %H:%M") == "2026-09-20 17:00"
    assert retreats[0]["url"] == (
        "https://tmbcc.org/news-minyak-rinpoche-vajrabhairava-retreat-2026"
    )


def test_news_posts_already_past_are_skipped(monkeypatch):
    events = _scraper(monkeypatch).fetch_events(now=NOW)
    assert all("Vajrabhairava" not in e["title"] for e in events)


def test_calendar_written_with_events(monkeypatch, tmp_path):
    scraper = _scraper(monkeypatch)
    cal = scraper.create_calendar(scraper.fetch_events(now=NOW))
    out = tmp_path / "tmbcc.ics"
    out.write_bytes(cal.to_ical())

    assert out.read_text().count("BEGIN:VEVENT") == 4


def test_failed_events_fetch_fails_the_run(monkeypatch, tmp_path):
    # /news holds a future retreat at this date, so a run that ignores the
    # dead /events page writes a partial calendar instead of failing.
    pages = {NEWS_URL: (FIXTURES / "tmbcc_news_page.html").read_text()}
    scraper = TmbccScraper()
    monkeypatch.setattr(scraper, "_fetch", lambda url: pages.get(url))
    _freeze_now(monkeypatch, RETREAT_NOW)

    out = tmp_path / "tmbcc.ics"
    with pytest.raises(SourceNotReachedError):
        scraper.run(str(out))
    assert not out.exists()


def test_events_page_without_cards_fails_the_run(monkeypatch, tmp_path):
    # A 200 page with no cards means the card markup changed, not that the
    # source is quiet. /news alone must not turn that into an empty calendar.
    pages = {
        EVENTS_URL: "<html><body><main>Maintenance</main></body></html>",
        NEWS_URL: (FIXTURES / "tmbcc_news_page.html").read_text(),
    }
    scraper = TmbccScraper()
    monkeypatch.setattr(scraper, "_fetch", lambda url: pages.get(url))
    _freeze_now(monkeypatch, RETREAT_NOW)

    out = tmp_path / "tmbcc.ics"
    with pytest.raises(SourceNotReachedError):
        scraper.run(str(out))
    assert not out.exists()
