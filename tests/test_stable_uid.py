#!/usr/bin/env python3
"""Stable fallback identity and the one-time re-key backfill."""

import json
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import rekey_fallback_uids as rekey

from scrapers.lib.base import BaseScraper
from scrapers.lib.utils import stable_uid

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


def _row(event_id, start_time, **overrides):
    row = {
        "id": event_id,
        "source": "Sycamore Land Trust",
        "source_uid": f"old-{event_id}@{DOMAIN}",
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
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        monkeypatch.setattr(rekey, "fetch_default_urls", lambda *args: {})
        monkeypatch.setattr(
            rekey,
            "fetch_events",
            lambda sources, city=None: [_row(1, "2026-07-15T23:00:00+00:00")],
        )
        monkeypatch.setattr(rekey, "_patch", lambda *args: calls.append(args))

        assert rekey.main(["--source", "Sycamore Land Trust", "--apply"]) == 0

        new_uid = calls[0][2]["source_uid"]
        assert calls == [
            ("events", {"id": "eq.1"}, {"source_uid": new_uid}),
            (
                "event_enrichments",
                {"source_uid": f"eq.old-1@{DOMAIN}"},
                {"source_uid": new_uid},
            ),
            (
                "category_overrides",
                {"source_uid": f"eq.old-1@{DOMAIN}"},
                {"source_uid": new_uid},
            ),
        ]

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
