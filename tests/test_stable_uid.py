#!/usr/bin/env python3
"""Stable fallback identity and the one-time re-key backfill."""

import json
import sys
from datetime import UTC, date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import rekey_fallback_uids as rekey

from scrapers.lib.base import BaseScraper
from scrapers.lib.utils import generate_uid, stable_uid

TZ = ZoneInfo("America/Indiana/Indianapolis")
DOMAIN = "sycamorelandtrust.org"


class _Scraper(BaseScraper):
    name = "Test Source"
    domain = DOMAIN
    timezone = "America/Indiana/Indianapolis"

    def fetch_events(self):
        return []


def _event(**overrides):
    data = {
        "title": "Guided Hike",
        "dtstart": datetime(2026, 7, 15, 19, 0, tzinfo=TZ),
        "location": "Beanblossom Bottoms",
        "url": "",
    }
    data.update(overrides)
    return data


class TestStableUid:
    def test_start_time_does_not_change_the_key(self):
        earlier = stable_uid("Guided Hike", _event()["dtstart"], "Trail", "", DOMAIN)
        later = stable_uid(
            "Guided Hike",
            _event(dtstart=datetime(2026, 7, 15, 19, 30, tzinfo=TZ))["dtstart"],
            "Trail",
            "",
            DOMAIN,
        )

        assert earlier == later

    def test_a_different_date_changes_the_key(self):
        first = stable_uid("Guided Hike", _event()["dtstart"], "Trail", "", DOMAIN)
        second = stable_uid(
            "Guided Hike",
            datetime(2026, 7, 16, 19, 0, tzinfo=TZ),
            "Trail",
            "",
            DOMAIN,
        )

        assert first != second

    def test_a_different_location_changes_the_key(self):
        first = stable_uid("Guided Hike", _event()["dtstart"], "Trail", "", DOMAIN)
        second = stable_uid("Guided Hike", _event()["dtstart"], "Barn", "", DOMAIN)

        assert first != second

    def test_the_event_url_is_the_identity_when_present(self):
        url = "https://sycamorelandtrust.org/events/guided-hike/"
        first = stable_uid("Guided Hike", _event()["dtstart"], "Trail", url, DOMAIN)
        rescheduled = stable_uid(
            "Guided Hike", datetime(2026, 7, 16, 9, 0, tzinfo=TZ), "Barn", url, DOMAIN
        )

        assert first == rescheduled
        assert first != stable_uid("Guided Hike", _event()["dtstart"], "Trail", "", DOMAIN)

    def test_an_all_day_date_is_accepted(self):
        first = stable_uid("Festival", date(2026, 7, 15), "Park", "", DOMAIN)
        second = stable_uid("Festival", date(2026, 7, 15), "Park", "", DOMAIN)

        assert first == second
        assert first != stable_uid("Festival", date(2026, 7, 16), "Park", "", DOMAIN)

    def test_cleaned_and_raw_titles_share_a_key(self):
        raw = stable_uid("Rock &amp; Roll <b>Night</b>", _event()["dtstart"], "", "", DOMAIN)
        cleaned = stable_uid("Rock & Roll Night", _event()["dtstart"], "", "", DOMAIN)

        assert raw == cleaned


class TestBaseFallbackUid:
    def test_the_source_default_url_is_not_identity(self):
        scraper = _Scraper()
        scraper.default_url = "https://sycamorelandtrust.org/events/"
        with_url = scraper.fallback_uid(_event(url=scraper.default_url))

        assert with_url == scraper.fallback_uid(_event())

    def test_reschedule_keeps_the_key(self):
        scraper = _Scraper()

        assert scraper.fallback_uid(_event()) == scraper.fallback_uid(
            _event(dtstart=datetime(2026, 7, 15, 19, 30, tzinfo=TZ))
        )


def _legacy_uid(start_time: str, title: str = "Guided Hike") -> str:
    start = datetime.fromisoformat(start_time).astimezone(TZ)
    return generate_uid(title, start, DOMAIN)


def _row(event_id, start_time, **overrides):
    row = {
        "id": event_id,
        "source": "Sycamore Land Trust",
        "source_uid": _legacy_uid(start_time),
        "title": "Guided Hike",
        "start_time": start_time,
        "location": "Beanblossom Bottoms",
        "url": "",
        "city": "bloomington",
    }
    row.update(overrides)
    return row


class TestBackfill:
    def test_a_rescheduled_fixture_maps_to_one_key(self):
        plan = rekey.plan_rekey(
            [
                _row(1, "2026-07-15T23:00:00+00:00"),
                _row(2, "2026-07-15T23:30:00+00:00"),
            ]
        )

        assert len({change.new_uid for change in plan.changes}) == 1

    def test_the_source_default_url_is_not_identity(self):
        default = "https://sycamorelandtrust.org/events/"
        plan = rekey.plan_rekey(
            [_row(1, "2026-07-15T23:00:00+00:00", url=default)],
            default_urls={"Sycamore Land Trust": default},
        )

        assert plan.changes[0].new_uid == stable_uid(
            "Guided Hike", _event()["dtstart"], "Beanblossom Bottoms", "", DOMAIN
        )

    def test_default_urls_are_read_from_the_registered_command(self, monkeypatch):
        monkeypatch.setattr(
            rekey,
            "_request",
            lambda method, path: json.dumps(
                [
                    {
                        "name": "IU Athletics",
                        "scraper_cmd": (
                            'python scrapers/ticketmaster.py --name "IU Athletics" '
                            '--default-url "https://iuhoosiers.com/"'
                        ),
                    }
                ]
            ),
        )

        assert rekey.fetch_default_urls(["IU Athletics"]) == {
            "IU Athletics": "https://iuhoosiers.com/"
        }

    def test_two_old_events_on_one_key_are_reported_as_a_pair(self):
        plan = rekey.plan_rekey(
            [
                _row(1, "2026-07-15T23:00:00+00:00"),
                _row(2, "2026-07-15T23:30:00+00:00"),
            ]
        )

        assert len(plan.collisions) == 1
        assert plan.collisions[0].left.event_id == 1
        assert plan.collisions[0].right.event_id == 2

    def test_dry_run_reports_collisions_and_writes_nothing(self, monkeypatch, capsys):
        calls = []
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        monkeypatch.setattr(rekey, "fetch_default_urls", lambda *args: {})
        monkeypatch.setattr(
            rekey,
            "fetch_events",
            lambda sources, city=None: [
                _row(1, "2026-07-15T23:00:00+00:00"),
                _row(2, "2026-07-15T23:30:00+00:00"),
            ],
        )
        monkeypatch.setattr(rekey, "_patch", lambda *args: calls.append(args))

        assert rekey.main(["--source", "Sycamore Land Trust", "--dry-run"]) == 0

        assert calls == []
        assert "COLLISION" in capsys.readouterr().out

    def test_apply_rekeys_the_event_and_both_durable_child_keys(self, monkeypatch):
        calls = []
        row = _row(1, "2026-07-15T23:00:00+00:00")
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        monkeypatch.setattr(rekey, "fetch_default_urls", lambda *args: {})
        monkeypatch.setattr(rekey, "fetch_events", lambda sources, city=None: [row])
        monkeypatch.setattr(rekey, "_patch", lambda *args: calls.append(args))

        assert rekey.main(["--source", "Sycamore Land Trust", "--apply"]) == 0

        new_uid = calls[0][2]["source_uid"]
        assert calls == [
            ("events", {"id": "eq.1"}, {"source_uid": new_uid}),
            (
                "event_enrichments",
                {"source_uid": f"eq.{row['source_uid']}"},
                {"source_uid": new_uid},
            ),
            (
                "category_overrides",
                {"source_uid": f"eq.{row['source_uid']}"},
                {"source_uid": new_uid},
            ),
        ]

    def test_a_partial_apply_is_repaired_by_a_rerun(self):
        row = _row(1, "2026-07-15T23:00:00+00:00")
        first_plan = rekey.plan_rekey([row])
        applied = dict(row, source_uid=first_plan.changes[0].new_uid)
        calls = []

        rekey.apply_plan(rekey.plan_rekey([applied]), lambda *args: calls.append(args))

        assert all(resource != "events" for resource, _, _ in calls)
        patched = {(resource, filters["source_uid"]) for resource, filters, _ in calls}
        assert ("event_enrichments", f"eq.{row['source_uid']}") in patched
        assert ("category_overrides", f"eq.{row['source_uid']}") in patched

    def test_a_non_fallback_uid_is_refused(self):
        row = _row(1, "2026-07-15T23:00:00+00:00")
        row["source_uid"] = "de6306025af4c421e207e07a3069777e@visitbloomington.com"

        with pytest.raises(ValueError, match="not an old fallback uid"):
            rekey.plan_rekey([row])

    def test_assume_fallback_allows_a_cleaned_title(self):
        row = _row(1, "2026-07-15T23:00:00+00:00")
        row["source_uid"] = "de6306025af4c421e207e07a3069777e@visitbloomington.com"

        plan = rekey.plan_rekey([row], assume_fallback=True)

        assert plan.changes[0].old_uid == row["source_uid"]

    @pytest.mark.parametrize("variant", ["naive", "utc", "date"])
    def test_old_formula_start_variants_are_recognised(self, variant):
        row = _row(1, "2026-07-15T23:00:00+00:00")
        local = datetime.fromisoformat(row["start_time"]).astimezone(TZ)
        value = {
            "naive": local.replace(tzinfo=None),
            "utc": local.astimezone(UTC),
            "date": local.date(),
        }[variant]
        row["source_uid"] = generate_uid("Guided Hike", value, DOMAIN)

        plan = rekey.plan_rekey([row])

        assert plan.changes[0].old_uid == row["source_uid"]

    def test_an_html_escaped_title_is_recognised(self):
        row = _row(1, "2026-07-15T23:00:00+00:00", title="Rock & Roll")
        local = datetime.fromisoformat(row["start_time"]).astimezone(TZ)
        row["source_uid"] = generate_uid("Rock &amp; Roll", local, DOMAIN)

        plan = rekey.plan_rekey([row])

        assert plan.changes[0].old_uid == row["source_uid"]

    def test_child_keys_after_a_partial_apply_include_the_old_uid(self):
        row = _row(1, "2026-07-15T23:00:00+00:00")
        first_plan = rekey.plan_rekey([row])
        applied = dict(row, source_uid=first_plan.changes[0].new_uid)

        change = rekey.plan_rekey([applied]).changes[0]

        assert row["source_uid"] in change.child_keys

    def test_child_keys_for_a_normal_row_are_the_current_uid(self):
        row = _row(1, "2026-07-15T23:00:00+00:00")

        change = rekey.plan_rekey([row]).changes[0]

        assert change.child_keys == (row["source_uid"],)

    def test_a_non_fallback_source_is_refused_before_writing(self, monkeypatch, capsys):
        calls = []
        row = _row(1, "2026-07-15T23:00:00+00:00")
        row["source_uid"] = "de6306025af4c421e207e07a3069777e@visitbloomington.com"
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        monkeypatch.setattr(rekey, "fetch_default_urls", lambda *args: {})
        monkeypatch.setattr(rekey, "fetch_events", lambda sources, city=None: [row])
        monkeypatch.setattr(rekey, "_patch", lambda *args: calls.append(args))

        assert rekey.main(["--source", "Visit Bloomington", "--apply"]) == 1

        assert calls == []
        assert "not an old fallback uid" in capsys.readouterr().err

    def test_an_unknown_city_timezone_fails(self):
        with pytest.raises(ValueError, match="no known timezone"):
            rekey.plan_rekey([_row(1, "2026-07-15T23:00:00+00:00", city="unknown")])

    def test_apply_refuses_to_run_while_keys_collide(self, monkeypatch, capsys):
        calls = []
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        monkeypatch.setattr(rekey, "fetch_default_urls", lambda *args: {})
        monkeypatch.setattr(
            rekey,
            "fetch_events",
            lambda sources, city=None: [
                _row(1, "2026-07-15T23:00:00+00:00"),
                _row(2, "2026-07-15T23:30:00+00:00"),
            ],
        )
        monkeypatch.setattr(rekey, "_patch", lambda *args: calls.append(args))

        assert rekey.main(["--source", "Sycamore Land Trust", "--apply"]) == 1

        assert calls == []
        assert "Refusing to apply" in capsys.readouterr().err
