#!/usr/bin/env python3
"""Naive source timestamps mean the Source's wall clock, not UTC (ticket 06).

JSON-LD, Eventbrite, and DICE parsed a zoneless timestamp with `assume_utc`, so
an evening event vanished from the afternoon Build. A naive value now means the
Source's declared zone (falling back to the city zone); date-only values are
all-day; explicit offsets and `Z` keep their meaning.
"""

import sys
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

_proj_root = Path(__file__).parent.parent
sys.path.insert(0, str(_proj_root))
sys.path.insert(0, str(_proj_root / "scrapers"))

import lib.timeutil as flat_timeutil  # noqa: E402

from scrapers.dice_venue import DiceApiScraper  # noqa: E402
from scrapers.eventbrite import EventbriteScraper  # noqa: E402
from scrapers.lib import timeutil  # noqa: E402
from scrapers.lib.dice import DiceVenueScraper  # noqa: E402
from scrapers.lib.jsonld import JsonLdScraper  # noqa: E402

TZ_NAME = "America/Indiana/Indianapolis"
TZ = ZoneInfo(TZ_NAME)

# The evening Build: 18:00 local on 2026-11-29. A naive 20:00 is still ahead,
# but reads as 20:00Z under `assume_utc` and is dropped.
NOW = datetime(2026, 11, 29, 23, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def evening_build(monkeypatch):
    # The repo's script bootstrap imports the same file as both `lib.timeutil`
    # (from scrapers/) and `scrapers.lib.timeutil` (from the repo root).
    for module in (timeutil, flat_timeutil):
        monkeypatch.setattr(module, "utc_now", lambda: NOW)


class _JsonLd(JsonLdScraper):
    name = "Test Source"
    domain = "example.com"
    timezone = TZ_NAME

    def fetch_events(self):
        return []


def _parse_jsonld(start, end=None):
    item = {"@type": "Event", "name": "Late Show", "startDate": start}
    if end is not None:
        item["endDate"] = end
    return _JsonLd()._parse_event(item)


def _parse_eventbrite(start, end=None):
    item = {"@type": "Event", "name": "Late Show", "startDate": start}
    if end is not None:
        item["endDate"] = end
    scraper = EventbriteScraper("https://www.eventbrite.com/o/test", "Test Source")
    scraper.timezone = TZ_NAME
    return scraper._parse_item(item, "https://www.eventbrite.com/e/test")


def _parse_dice_venue(start, end=None):
    scraper = DiceVenueScraper()
    scraper.name = "Test Source"
    scraper.timezone = TZ_NAME
    item = {"name": "Late Show", "startDate": start}
    if end is not None:
        item["endDate"] = end
    return scraper._parse_event(item, "https://link.dice.fm/test")


def _parse_dice_api(start, end=None):
    scraper = DiceApiScraper("Test Source", [], "Bloomington", None, "", tz=TZ_NAME)
    item = {"name": "Late Show", "date": start}
    if end is not None:
        item["date_end"] = end
    return scraper._parse_event(item)


DRIVERS = [
    pytest.param(_parse_jsonld, id="jsonld"),
    pytest.param(_parse_eventbrite, id="eventbrite"),
    pytest.param(_parse_dice_venue, id="dice-venue"),
    pytest.param(_parse_dice_api, id="dice-api"),
]


@pytest.mark.parametrize("parse", DRIVERS)
def test_naive_evening_start_is_kept(parse):
    event = parse("2026-11-29T20:00:00")
    assert event is not None
    assert event["dtstart"] == datetime(2026, 11, 29, 20, 0, tzinfo=TZ)


@pytest.mark.parametrize("parse", DRIVERS)
def test_date_only_start_is_kept_and_anchored_to_local_midnight(parse):
    event = parse("2026-11-29")
    assert event is not None
    assert event["dtstart"] == datetime(2026, 11, 29, 0, 0, tzinfo=TZ)


@pytest.mark.parametrize("parse", DRIVERS)
def test_explicit_offset_is_unchanged(parse):
    event = parse("2026-11-29T20:00:00-05:00")
    assert event is not None
    assert event["dtstart"] == datetime(2026, 11, 29, 20, 0, tzinfo=timezone(timedelta(hours=-5)))


@pytest.mark.parametrize("parse", DRIVERS)
def test_utc_z_start_is_unchanged(parse):
    event = parse("2026-11-30T01:00:00Z")
    assert event is not None
    assert event["dtstart"] == datetime(2026, 11, 30, 1, 0, tzinfo=UTC)


@pytest.mark.parametrize("parse", DRIVERS)
def test_naive_end_follows_the_same_rule(parse):
    event = parse("2026-11-29T20:00:00", "2026-11-29T23:30:00")
    assert event is not None
    assert event["dtend"] == datetime(2026, 11, 29, 23, 30, tzinfo=TZ)


@pytest.mark.parametrize("parse", DRIVERS)
def test_mixed_offset_start_and_naive_end_ends_after_start(parse):
    event = parse("2026-11-29T23:00:00-05:00", "2026-11-30T01:00:00")
    assert event is not None
    assert event["dtend"] > event["dtstart"]
    assert event["dtend"] == datetime(2026, 11, 30, 1, 0, tzinfo=TZ)


@pytest.mark.parametrize("parse", DRIVERS)
def test_past_naive_start_is_dropped(parse):
    assert parse("2026-11-29T10:00:00") is None


@pytest.mark.parametrize("parse", DRIVERS)
def test_yesterday_date_only_is_dropped(parse):
    assert parse("2026-11-28") is None


def test_naive_evening_is_stored_at_the_local_wall_clock():
    event = _parse_jsonld("2026-11-29T20:00:00")
    assert event is not None
    ical = _JsonLd().create_calendar([event]).to_ical().decode()
    assert "DTSTART;TZID=America/Indiana/Indianapolis:20261129T200000" in ical


def test_date_only_is_stored_at_local_midnight():
    event = _parse_jsonld("2026-11-29")
    assert event is not None
    ical = _JsonLd().create_calendar([event]).to_ical().decode()
    assert "DTSTART;TZID=America/Indiana/Indianapolis:20261129T000000" in ical


def test_create_event_reads_a_naive_end_in_the_source_zone():
    event = _JsonLd().create_event(
        {
            "title": "Mixed",
            "dtstart": datetime(2026, 11, 29, 23, 0, tzinfo=timezone(timedelta(hours=-5))),
            "dtend": datetime(2026, 11, 30, 1, 0),  # noqa: DTZ001 - naive source wall clock
        }
    )
    assert event is not None
    ical = event.to_ical().decode()
    assert "DTSTART;TZID=America/Indiana/Indianapolis:20261129T230000" in ical
    assert "DTEND;TZID=America/Indiana/Indianapolis:20261130T010000" in ical


def test_create_event_gives_a_non_advancing_end_one_hour_after_the_start():
    event = _JsonLd().create_event(
        {
            "title": "Mixed",
            "dtstart": datetime(2026, 11, 29, 23, 0, tzinfo=timezone(timedelta(hours=-5))),
            "dtend": datetime(2026, 11, 29, 22, 0),  # noqa: DTZ001 - naive source wall clock
        }
    )
    assert event is not None
    ical = event.to_ical().decode()
    assert "DTSTART;TZID=America/Indiana/Indianapolis:20261129T230000" in ical
    assert "DTEND;TZID=America/Indiana/Indianapolis:20261130T000000" in ical


def test_create_event_without_an_end_keeps_the_start_as_the_end():
    event = _JsonLd().create_event(
        {
            "title": "No end",
            "dtstart": datetime(2026, 11, 29, 23, 0, tzinfo=timezone(timedelta(hours=-5))),
        }
    )
    assert event is not None
    ical = event.to_ical().decode()
    assert "DTSTART;TZID=America/Indiana/Indianapolis:20261129T230000" in ical
    assert "DTEND;TZID=America/Indiana/Indianapolis:20261129T230000" in ical


def test_naive_value_without_a_declared_zone_uses_the_city_timezone():
    assert timeutil.in_source_zone(
        datetime(2026, 11, 29, 20, 0)  # noqa: DTZ001 - naive source wall clock
    ) == datetime(2026, 11, 29, 20, 0, tzinfo=ZoneInfo(timeutil.DEFAULT_TIMEZONE))


def test_assume_utc_still_means_utc():
    assert timeutil.assume_utc(
        datetime(2026, 11, 29, 20, 0)  # noqa: DTZ001 - naive source wall clock
    ) == datetime(2026, 11, 29, 20, 0, tzinfo=UTC)
