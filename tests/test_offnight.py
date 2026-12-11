#!/usr/bin/env python3
"""Tests for the Off Night Productions scraper (Canva site blocks)."""

import sys
from datetime import date, timedelta
from pathlib import Path

# Add project root and scrapers/ to path so scraper imports resolve
_proj_root = Path(__file__).parent.parent
sys.path.insert(0, str(_proj_root))
sys.path.insert(0, str(_proj_root / "scrapers"))

from scrapers.offnight import (  # noqa: E402
    SITE_URL,
    OffNightScraper,
    expand_date_line,
    parse_productions,
)

FIXTURE = Path(__file__).parent / "fixtures" / "bloomington" / "offnight_home.html"
TODAY = date(2026, 12, 10)


def _fixture_html() -> str:
    return FIXTURE.read_text()


def test_expand_date_line_ranges():
    assert expand_date_line("FEBRUARY 7\u201310, 2027") == [date(2027, 2, d) for d in (7, 8, 9, 10)]
    # Second range inherits the first segment's month.
    assert expand_date_line("JUNE 20\u201323 & 27\u201330, 2027") == [
        date(2027, 6, d) for d in (20, 21, 22, 23, 27, 28, 29, 30)
    ]
    assert expand_date_line("DECEMBER 10, 2023") == [date(2023, 12, 10)]
    # A following monthless segment inherits the range's end month.
    assert expand_date_line("JUNE 30\u2013JULY 2 & 7\u20139, 2027") == [
        date(2027, 6, 30),
        date(2027, 7, 1),
        date(2027, 7, 2),
        date(2027, 7, 7),
        date(2027, 7, 8),
        date(2027, 7, 9),
    ]
    # Cross-month range names both months.
    assert expand_date_line("AUGUST 30\u2013SEPTEMBER 2, 2027") == [
        date(2027, 8, 30),
        date(2027, 8, 31),
        date(2027, 9, 1),
        date(2027, 9, 2),
    ]


def test_expand_date_line_impossible_date_is_unparseable():
    # A typo'd day (2027 is not a leap year) skips the block instead of
    # killing the whole scraper run with ValueError.
    assert expand_date_line("FEBRUARY 29, 2027") == []
    assert expand_date_line("APRIL 31, 2027") == []


def test_expand_date_line_cross_year_range():
    # The trailing year belongs to the end month: a Dec–Jan run announced
    # for January 2027 starts in December 2026.
    assert expand_date_line("DECEMBER 29\u2013JANUARY 3, 2027") == [
        date(2026, 12, 29),
        date(2026, 12, 30),
        date(2026, 12, 31),
        date(2027, 1, 1),
        date(2027, 1, 2),
        date(2027, 1, 3),
    ]


def test_expand_date_line_month_only_is_unparseable():
    # "NOVEMBER 2027" announces a production with no performance days yet.
    assert expand_date_line("NOVEMBER 2027") == []


def test_parse_productions_extracts_upcoming_shows():
    events = parse_productions(_fixture_html(), today=TODAY)
    by_title = {}
    for e in events:
        by_title.setdefault(e["title"], []).append(e)

    assert set(by_title) == {
        "HAVING OUR SAY: THE DELANY SISTERS\u2019 FIRST 100 YEARS",
        "Porcelain",
    }

    having = by_title["HAVING OUR SAY: THE DELANY SISTERS\u2019 FIRST 100 YEARS"]
    assert [e["dtstart"] for e in having] == [date(2027, 2, d) for d in (7, 8, 9, 10)]
    assert {e["location"] for e in having} == {"Constellation Playhouse, Bloomington, IN"}
    assert "two sisters" in having[0]["description"]

    porcelain = by_title["Porcelain"]
    assert [e["dtstart"] for e in porcelain] == [
        date(2027, 6, d) for d in (20, 21, 22, 23, 27, 28, 29, 30)
    ]
    assert {e["location"] for e in porcelain} == {"Waldron Firebay, Bloomington, IN"}


def test_parse_productions_are_all_day():
    # The site publishes date ranges only; no performance time is invented.
    for e in parse_productions(_fixture_html(), today=TODAY):
        assert type(e["dtstart"]) is date
        assert e["dtend"] == e["dtstart"] + timedelta(days=1)
        assert e["url"] == "https://offnight.ludus.com/index.php"


def test_parse_productions_skips_unknown_season_label():
    # Fragment blocks whose first line is next season's production-type
    # label must not become garbage-titled events.
    html = (
        '<script>{"a":{"C":{"A":["SPRING MAINSTAGE PRODUCTION",'
        '"FEBRUARY 7, 2027","Waldron Firebay",'
        '"A description line that is quite long here."]}},'
        '{"a":{"C":{"A":["PRODUCTION",'
        '"FEBRUARY 8, 2027","Waldron Firebay",'
        '"A description line that is quite long here."]}}}</script>'
    )
    assert parse_productions(html, today=TODAY) == []


def test_parse_productions_drops_past_and_month_only():
    # By March 2027 the February staged reading is past; POTUS (month-only
    # November 2027) never appears until concrete days are published.
    events = parse_productions(_fixture_html(), today=date(2027, 3, 1))
    assert {e["title"] for e in events} == {"Porcelain"}


def test_fetch_html_decodes_utf8_without_charset(monkeypatch):
    # The live page declares no charset, so requests' default latin-1
    # decoding mangles the en-dash in "FEBRUARY 7–10, 2027"; the scraper
    # must decode the UTF-8 bytes itself.
    import scrapers.offnight as offnight

    class StubResponse:
        content = _fixture_html().encode("utf-8")
        encoding = "ISO-8859-1"

        @property
        def text(self):
            return self.content.decode(self.encoding)

        def raise_for_status(self):
            pass

    monkeypatch.setattr(offnight.requests, "get", lambda url, **kw: StubResponse())
    html = OffNightScraper()._fetch_html(SITE_URL)
    assert html is not None
    assert "FEBRUARY 7\u201310, 2027" in html


def test_scraper_fetch_marks_source_reached(monkeypatch):
    scraper = OffNightScraper()
    monkeypatch.setattr(scraper, "_fetch_html", lambda url: _fixture_html())
    monkeypatch.setattr(scraper, "_today", lambda: TODAY)
    events = scraper.fetch_events()
    assert len(events) == 12
    assert scraper._source_reached is True


def test_scraper_today_is_source_local(monkeypatch):
    # 00:30 UTC is 19:30 the previous day in Bloomington. A UTC "today"
    # would already read tomorrow and drop that day's shows before curtain.
    from datetime import UTC, datetime, tzinfo

    import scrapers.offnight as offnight

    class FixedNow(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> FixedNow:
            instant = cls(2026, 12, 11, 0, 30, tzinfo=UTC)
            return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

    monkeypatch.setattr(offnight, "datetime", FixedNow)
    scraper = OffNightScraper()
    assert scraper._today() == date(2026, 12, 10)

    show_day_html = (
        '<script>{"a":{"C":{"A":["Test Show","Written by X",'
        '"DECEMBER 10, 2026","Waldron Firebay",'
        '"A description line that is quite long here."]}}}</script>'
    )
    monkeypatch.setattr(scraper, "_fetch_html", lambda url: show_day_html)
    assert len(scraper.fetch_events()) == 1


def test_scraper_fetch_uses_injected_today(monkeypatch):
    # Seam check: a "today" after every fixture date yields no events,
    # regardless of the real clock the test runs under. The payload was
    # recognized, so the source still counts as reached (quiet, not false).
    scraper = OffNightScraper()
    monkeypatch.setattr(scraper, "_fetch_html", lambda url: _fixture_html())
    monkeypatch.setattr(scraper, "_today", lambda: date(2027, 7, 1))
    assert scraper.fetch_events() == []
    assert scraper._source_reached is True


def test_scraper_unrecognized_response_is_not_reached(monkeypatch):
    # A 200 carrying no Canva production blocks (challenge/maintenance
    # page) must not mark the source reached: the resulting empty
    # calendar would be a false quiet and its rows would be swept.
    scraper = OffNightScraper()
    monkeypatch.setattr(scraper, "_fetch_html", lambda url: "<html><body>Maintenance</body></html>")
    assert scraper.fetch_events() == []
    assert getattr(scraper, "_source_reached", False) is False
