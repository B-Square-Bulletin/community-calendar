#!/usr/bin/env python3
"""combine_ics de-duplication tests (#150 item 7).

combine_ics used to run a title+date cross-source merge (``dedupe_cross_source``)
between UID de-duplication and ICS assembly, so a fuzzy title match could delete
a listing *before* the confidence route ever saw it. That layer is retired: the
only de-duplication combine_ics performs is by UID, and
``scripts/ics_to_json.py``'s route is the one authority on whether two different
listings are one event.

The integration tests below drive the real ``combine_ics_files`` and
``ics_to_json`` boundary: both same-title listings survive combination, and only
the route removes one.
"""

import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from scripts import combine_ics
from scripts.combine_ics import combine_ics_files, dedupe_by_uid
from scripts.ics_to_json import ics_to_json
from tests.helpers import VTIMEZONE_LA, make_ics, make_vevent

# ===========================================================================
# UID-level de-duplication (the only de-duplication combine_ics keeps)
# ===========================================================================


def _event(uid, title="Heist"):
    if uid is None:
        content = f"SUMMARY:{title}\r\nLOCATION:Waldron Auditorium\r\n"
    else:
        content = f"SUMMARY:{title}\r\nUID:{uid}\r\nLOCATION:Waldron Auditorium\r\n"
    return {"dtstart": None, "content": content}


class TestDedupeByUid:
    def test_keeps_only_the_first_listing_for_a_repeated_uid(self):
        first = _event("dup-uid", title="Early Copy")
        second = _event("dup-uid", title="Late Copy")

        kept = dedupe_by_uid([first, second])

        assert kept == [first]

    def test_listings_without_a_uid_are_never_dropped(self):
        # Missing identity must fail closed upstream in the route, not silently
        # disappear at combination.
        no_uid_a = _event(None, title="No UID A")
        no_uid_b = _event(None, title="No UID B")

        kept = dedupe_by_uid([no_uid_a, no_uid_b])

        assert kept == [no_uid_a, no_uid_b]


# ===========================================================================
# No title-based deletion before the confidence route
# ===========================================================================


def _write_source_ics(tmp_path, name, summary, location, uid, dtstart):
    event = make_vevent(summary, dtstart, "DTEND:20990601T190000Z", uid)
    event = event.replace("END:VEVENT", f"LOCATION:{location}\r\nEND:VEVENT")
    (tmp_path / f"{name}.ics").write_text(make_ics(event, vtimezone=VTIMEZONE_LA), encoding="utf-8")


def _combine(tmp_path, now=None):
    """Combine the ICS files in ``tmp_path``; return the combined ICS text."""
    combined = tmp_path / "combined.ics"
    combine_ics_files(tmp_path, combined, "Test Calendar", now=now)
    return combined.read_text(encoding="utf-8")


class TestNoTitleDeletionBeforeRoute:
    def test_retired_model_deduper_cannot_delete_before_the_confidence_route(
        self, tmp_path, monkeypatch
    ):
        _write_source_ics(
            tmp_path,
            "alpha",
            "Different Listing A",
            "Waldron Auditorium",
            "uid-alpha",
            "DTSTART:20990601T180000Z",
        )
        _write_source_ics(
            tmp_path,
            "beta",
            "Different Listing B",
            "Waldron Auditorium",
            "uid-beta",
            "DTSTART:20990601T180000Z",
        )
        # The retired flag is the resurrection vector: setting it must change nothing.
        monkeypatch.setenv("ENABLE_FUZZY_DEDUP", "1")

        # Retired, not merely off by default.
        assert not hasattr(combine_ics, "dedupe_fuzzy")

        combined = _combine(tmp_path)

        assert "UID:uid-alpha" in combined
        assert "UID:uid-beta" in combined

    def test_combine_keeps_same_title_listings_the_route_will_separate(self, tmp_path):
        # Two different venues (incompatible locations) carrying an identical
        # title at the same instant. The old title+date merge would have deleted
        # one here, overriding the location guard before the route ran.
        _write_source_ics(
            tmp_path,
            "alpha",
            "Rescheduled Show",
            "100 Elm St, Bloomington, IN",
            "uid-alpha",
            "DTSTART:20990601T180000Z",
        )
        _write_source_ics(
            tmp_path,
            "beta",
            "Rescheduled Show",
            "100 Elm St, Columbus, OH",
            "uid-beta",
            "DTSTART:20990601T180000Z",
        )

        combined = _combine(tmp_path)
        assert combined.count("BEGIN:VEVENT") == 2

        events = ics_to_json(
            tmp_path / "combined.ics",
            tmp_path / "events.json",
            future_only=False,
            city="bloomington",
        )

        assert {event["source_uid"] for event in events} == {"uid-alpha", "uid-beta"}
        assert all(event["duplicate_group"] is None for event in events)

    def test_route_is_the_only_place_a_same_title_listing_is_deleted(self, tmp_path):
        # Exact title, same instant, compatible locations: the route merges, so
        # the deletion is attributable to the audited exact-title band.
        _write_source_ics(
            tmp_path,
            "gamma",
            "Shared Concert",
            "Musical Arts Center",
            "uid-gamma",
            "DTSTART:20990601T180000Z",
        )
        _write_source_ics(
            tmp_path,
            "delta",
            "Shared Concert",
            "Musical Arts Center, 101 N Eagleson Ave, Bloomington, IN",
            "uid-delta",
            "DTSTART:20990601T180000Z",
        )

        combined = _combine(tmp_path)
        # Combination keeps both; only the route deletes.
        assert combined.count("BEGIN:VEVENT") == 2

        events = ics_to_json(
            tmp_path / "combined.ics",
            tmp_path / "events.json",
            future_only=False,
            city="bloomington",
        )

        assert len(events) == 1
        diagnostics = _route_diagnostics(tmp_path / "events.json")
        assert diagnostics["merge_deleted"] == 1


def _route_diagnostics(events_json):
    sidecar = Path(events_json).with_name(Path(events_json).stem + ".route.json")
    return json.loads(sidecar.read_text())


def test_a_pipe_in_a_source_name_is_kept(tmp_path):
    """The metadata line splits on the last pipe: names may contain one."""
    feeds_file = tmp_path / "feeds.txt"
    feeds_file.write_text(
        "# Open Mic | Tuesdays | https://example.invalid/calendar\n"
        "cities/bloomington/open_mic.ics\n"
        "# Plain |\n"
        "cities/bloomington/plain.ics\n"
    )

    assert combine_ics.parse_feeds_txt(feeds_file) == {
        "open_mic": "Open Mic | Tuesdays",
        "plain": "Plain",
    }


def _write_ics_with_end(tmp_path, name, summary, uid, dtstart, dtend):
    event = make_vevent(summary, dtstart, f"DTEND:{dtend}", uid)
    (tmp_path / f"{name}.ics").write_text(make_ics(event, vtimezone=VTIMEZONE_LA), encoding="utf-8")


def test_an_ongoing_multi_day_event_survives_to_events_json(tmp_path):
    """A festival that started yesterday is still running, not a past event."""
    now = datetime.now(UTC)
    ongoing_start = (now - timedelta(days=1)).strftime("%Y%m%dT%H%M%SZ")
    ongoing_end = (now + timedelta(days=1)).strftime("%Y%m%dT%H%M%SZ")
    ended_start = (now - timedelta(days=3)).strftime("%Y%m%dT%H%M%SZ")
    ended_end = (now - timedelta(days=2)).strftime("%Y%m%dT%H%M%SZ")
    _write_ics_with_end(
        tmp_path, "alpha", "Long Festival", "uid-ongoing", f"DTSTART:{ongoing_start}", ongoing_end
    )
    _write_ics_with_end(
        tmp_path, "beta", "Finished Fair", "uid-ended", f"DTSTART:{ended_start}", ended_end
    )

    combined = _combine(tmp_path)
    assert "Long Festival" in combined
    assert "Finished Fair" not in combined

    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == ["Long Festival"]


def test_an_ongoing_cross_month_event_survives_the_stale_url_filter(tmp_path):
    """An already-running event is not a stale future listing, whatever its URL."""
    now = datetime.now(UTC)
    started = (now - timedelta(days=2)).strftime("%Y%m%dT%H%M%SZ")
    ends = (now + timedelta(days=2)).strftime("%Y%m%dT%H%M%SZ")
    stale_url_date = (now - timedelta(days=400)).strftime("%Y/%m/%d")
    running = make_vevent("Cross Month Fest", f"DTSTART:{started}", f"DTEND:{ends}", "uid-cross")
    running = running.replace(
        "END:VEVENT", f"URL:https://example.invalid/{stale_url_date}/festival\r\nEND:VEVENT"
    )
    future_start = (now + timedelta(days=3)).strftime("%Y%m%dT%H%M%SZ")
    future_end = (now + timedelta(days=4)).strftime("%Y%m%dT%H%M%SZ")
    projected_url_date = (now + timedelta(days=3) - timedelta(days=400)).strftime("%Y/%m/%d")
    stale = make_vevent(
        "Stale Future", f"DTSTART:{future_start}", f"DTEND:{future_end}", "uid-stale"
    )
    stale = stale.replace(
        "END:VEVENT", f"URL:https://example.invalid/{projected_url_date}/other\r\nEND:VEVENT"
    )
    (tmp_path / "alpha.ics").write_text(
        make_ics(running + stale, vtimezone=VTIMEZONE_LA), encoding="utf-8"
    )

    combined = _combine(tmp_path)

    assert "Cross Month Fest" in combined
    assert "Stale Future" not in combined


def test_a_listing_that_started_hours_ago_survives_the_stale_url_filter(tmp_path):
    """A listing running since this morning has started, so its old URL date is moot."""
    now = datetime.now(UTC)
    started = (now - timedelta(hours=12)).strftime("%Y%m%dT%H%M%SZ")
    ends = (now + timedelta(hours=12)).strftime("%Y%m%dT%H%M%SZ")
    stale_url_date = (now - timedelta(days=400)).strftime("%Y/%m/%d")
    running = make_vevent(
        "Started This Morning", f"DTSTART:{started}", f"DTEND:{ends}", "uid-today"
    )
    running = running.replace(
        "END:VEVENT", f"URL:https://example.invalid/{stale_url_date}/today\r\nEND:VEVENT"
    )
    (tmp_path / "alpha.ics").write_text(make_ics(running, vtimezone=VTIMEZONE_LA), encoding="utf-8")

    _combine(tmp_path)
    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == ["Started This Morning"]


def test_a_started_listing_without_a_url_survives_the_stale_url_filter(tmp_path):
    """No URL means no URL date to judge, so a started listing is kept as before."""
    now = datetime.now(UTC)
    started = (now - timedelta(hours=12)).strftime("%Y%m%dT%H%M%SZ")
    ends = (now + timedelta(hours=12)).strftime("%Y%m%dT%H%M%SZ")
    event = make_vevent("No URL Listing", f"DTSTART:{started}", f"DTEND:{ends}", "uid-nourl")
    (tmp_path / "alpha.ics").write_text(make_ics(event, vtimezone=VTIMEZONE_LA), encoding="utf-8")

    _combine(tmp_path)
    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == ["No URL Listing"]


def test_a_future_tzid_listing_with_a_stale_url_is_dropped(tmp_path):
    """A TZID listing that has not started is still the projection the URL date catches."""
    now = datetime.now(UTC)
    stale_url_date = (now - timedelta(days=400)).strftime("%Y/%m/%d")
    start = (now + timedelta(days=3)).strftime("%Y%m%dT%H%M%S")
    end = (now + timedelta(days=4)).strftime("%Y%m%dT%H%M%S")
    projected = make_vevent(
        "Projected Future",
        f"DTSTART;TZID=America/Los_Angeles:{start}",
        f"DTEND;TZID=America/Los_Angeles:{end}",
        "uid-tzid",
    )
    projected = projected.replace(
        "END:VEVENT", f"URL:https://example.invalid/{stale_url_date}/projected\r\nEND:VEVENT"
    )
    (tmp_path / "alpha.ics").write_text(
        make_ics(projected, vtimezone=VTIMEZONE_LA), encoding="utf-8"
    )

    _combine(tmp_path)
    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == []


def test_a_tzid_listing_starting_in_two_hours_with_a_stale_url_is_dropped(tmp_path):
    """A TZID listing two hours out has not started, so the URL date still judges it."""
    now = datetime.now(UTC)
    tz = ZoneInfo("America/Indiana/Indianapolis")
    local_start = now + timedelta(hours=2)
    local_end = local_start + timedelta(hours=2)
    stale_url_date = (now - timedelta(days=400)).strftime("%Y/%m/%d")
    soon = make_vevent(
        "Two Hours Out",
        f"DTSTART;TZID=America/Indiana/Indianapolis:{local_start.astimezone(tz).strftime('%Y%m%dT%H%M%S')}",
        f"DTEND;TZID=America/Indiana/Indianapolis:{local_end.astimezone(tz).strftime('%Y%m%dT%H%M%S')}",
        "uid-soon",
    )
    soon = soon.replace(
        "END:VEVENT", f"URL:https://example.invalid/{stale_url_date}/soon\r\nEND:VEVENT"
    )
    (tmp_path / "alpha.ics").write_text(make_ics(soon, vtimezone=VTIMEZONE_LA), encoding="utf-8")

    _combine(tmp_path)
    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == []


def test_an_all_day_listing_today_with_no_end_survives_the_stale_url_filter(tmp_path):
    """An all-day listing today keeps its place: started, and no end to judge it by."""
    now = datetime.now(UTC)
    stale_url_date = (now - timedelta(days=400)).strftime("%Y/%m/%d")
    # The city under test decides which calendar day counts as "today": an
    # all-day date is anchored to the city zone, so the fixture must use it too.
    tz = ZoneInfo("America/Indiana/Indianapolis")
    local_today = datetime.now(tz).strftime("%Y%m%d")
    event = (
        "BEGIN:VEVENT\r\n"
        f"DTSTART;VALUE=DATE:{local_today}\r\n"
        "SUMMARY:All Day Today\r\n"
        "UID:uid-allday\r\n"
        f"URL:https://example.invalid/{stale_url_date}/all-day\r\n"
        "END:VEVENT\r\n"
    )
    (tmp_path / "alpha.ics").write_text(
        make_ics(event, tz_header=f"X-WR-TIMEZONE:{tz.key}"), encoding="utf-8"
    )

    _combine(tmp_path)
    events = ics_to_json(tmp_path / "combined.ics", tmp_path / "events.json", city="bloomington")

    assert [event["title"] for event in events] == ["All Day Today"]


def _write_occurrence(tmp_path, name, summary, uid, start, url):
    """Write one series occurrence whose permalink is ``url``."""
    end = start + timedelta(hours=2)
    event = make_vevent(
        summary,
        f"DTSTART:{start.strftime('%Y%m%dT%H%M%SZ')}",
        f"DTEND:{end.strftime('%Y%m%dT%H%M%SZ')}",
        uid,
    )
    event = event.replace("END:VEVENT", f"URL:{url}\r\nEND:VEVENT")
    (tmp_path / f"{name}.ics").write_text(make_ics(event, vtimezone=VTIMEZONE_LA), encoding="utf-8")


def _published_titles(tmp_path):
    events = ics_to_json(
        tmp_path / "combined.ics",
        tmp_path / "events.json",
        future_only=False,
        city="bloomington",
    )
    return [event["title"] for event in events]


def test_a_january_occurrence_keeps_a_december_permalink(tmp_path):
    """A series reuses one permalink; last month's URL is lag, not a projection."""
    _write_occurrence(
        tmp_path,
        "far",
        "FAR Photo Review",
        "uid-far-jan",
        datetime(2026, 1, 20, 19, 0, tzinfo=UTC),
        "https://thefar.org/2025/12/16/far-photo-review/",
    )

    _combine(tmp_path, now=datetime(2026, 1, 2, 12, 0, tzinfo=UTC))

    assert _published_titles(tmp_path) == ["FAR Photo Review"]


def test_the_same_permalink_survives_a_february_build(tmp_path):
    """The series' next occurrence keeps the December permalink into February."""
    _write_occurrence(
        tmp_path,
        "far",
        "FAR Photo Review",
        "uid-far-feb",
        datetime(2026, 2, 17, 19, 0, tzinfo=UTC),
        "https://thefar.org/2025/12/16/far-photo-review/",
    )

    _combine(tmp_path, now=datetime(2026, 2, 10, 12, 0, tzinfo=UTC))

    assert _published_titles(tmp_path) == ["FAR Photo Review"]


def test_a_listing_whose_url_is_a_year_before_its_start_is_dropped(tmp_path):
    """A URL a year older than the listing is the year-inference projection.

    Its URL month is the build month, so the coarse prior-month rule would have
    kept it. The lag against the listing's own start is what marks it stale.
    """
    _write_occurrence(
        tmp_path,
        "projected",
        "Projected Review",
        "uid-projected",
        datetime(2027, 1, 20, 19, 0, tzinfo=UTC),
        "https://thefar.org/2026/01/16/projected-review/",
    )
    _write_occurrence(
        tmp_path,
        "control",
        "Undated Listing",
        "uid-control",
        datetime(2027, 1, 20, 19, 0, tzinfo=UTC),
        "https://thefar.org/photo-review/",
    )

    _combine(tmp_path, now=datetime(2026, 1, 2, 12, 0, tzinfo=UTC))

    assert _published_titles(tmp_path) == ["Undated Listing"]


def test_the_url_lag_limit_separates_advance_notices_from_projections(tmp_path):
    """Ten months of lag is an advance notice; eleven is the year-inference projection."""
    start = datetime(2026, 12, 20, 19, 0, tzinfo=UTC)
    _write_occurrence(
        tmp_path,
        "inside",
        "Advance Notice",
        "uid-inside",
        start,
        "https://thefar.org/2026/02/16/advance-notice/",
    )
    _write_occurrence(
        tmp_path,
        "beyond",
        "Projected Year",
        "uid-beyond",
        start,
        "https://thefar.org/2026/01/16/projected-year/",
    )

    _combine(tmp_path, now=datetime(2026, 1, 2, 12, 0, tzinfo=UTC))

    assert _published_titles(tmp_path) == ["Advance Notice"]


def test_a_utc_start_is_judged_in_its_calendar_month(tmp_path):
    """The lag reads the local month, not the UTC month of a boundary instant."""
    # 2026-12-01T01:00Z is 2026-11-30 17:00 in Los Angeles. The /2026/01/ URL
    # is ten months before the local start but eleven before the UTC one.
    _write_occurrence(
        tmp_path,
        "boundary",
        "Month Boundary",
        "uid-boundary",
        datetime(2026, 12, 1, 1, 0, tzinfo=UTC),
        "https://thefar.org/2026/01/16/month-boundary/",
    )

    _combine(tmp_path, now=datetime(2026, 1, 2, 12, 0, tzinfo=UTC))

    assert _published_titles(tmp_path) == ["Month Boundary"]


def test_recurrence_expansion_uses_the_pinned_clock(tmp_path):
    """RRULE feeds expand around the override, not the real date."""
    weekly = make_vevent(
        "Weekly Stand-In",
        "DTSTART:20260101T190000Z",
        "DTEND:20260101T200000Z",
        "uid-rrule",
        rrule="FREQ=WEEKLY",
    )
    (tmp_path / "weekly.ics").write_text(make_ics(weekly, vtimezone=VTIMEZONE_LA), encoding="utf-8")

    _combine(tmp_path, now=datetime(2030, 1, 15, 12, 0, tzinfo=UTC))

    assert "Weekly Stand-In" in _published_titles(tmp_path)
