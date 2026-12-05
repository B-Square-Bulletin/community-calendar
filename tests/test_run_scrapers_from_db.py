#!/usr/bin/env python3
"""Tests for run_scrapers_from_db.py source_id recording (#232)."""

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import run_scrapers_from_db as rs


def _row(**overrides):
    row = {
        "id": 4,
        "city": "bloomington",
        "url": "cities/bloomington/iu_events.ics",
        "name": "IU Events",
        "feed_type": "scraper",
        "scraper_cmd": "python scrapers/example.py --output cities/bloomington/iu_events.ics",
    }
    row.update(overrides)
    return row


class TestRecordSourceId:
    def test_posts_the_output_stem(self, monkeypatch):
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")
        sent: list[tuple[str, str, dict]] = []

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def fake_urlopen(req, timeout=None):
            sent.append((req.get_method(), req.full_url, json.loads(req.data)))
            return FakeResponse()

        monkeypatch.setattr(rs.urllib.request, "urlopen", fake_urlopen)

        rs.record_source_id(_row())

        assert sent == [
            (
                "POST",
                "https://fake.supabase.co/rest/v1/rpc/record_feed_source",
                {"p_feed_id": 4, "p_source_id": "iu_events"},
            )
        ]

    def test_rows_without_an_id_are_skipped(self, monkeypatch):
        """feeds.txt fallback rows have no DB id, so there is nothing to record."""
        monkeypatch.setenv("SUPABASE_URL", "https://fake.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_KEY", "service-key")

        def boom(req, timeout=None):
            raise AssertionError("must not PATCH an id-less row")

        monkeypatch.setattr(rs.urllib.request, "urlopen", boom)

        rs.record_source_id(_row(id=None))


class TestRunRowsRecordsOnFailure:
    """The stem follows from the row, so a failed run must still record it;
    otherwise a scraper broken since deploy never maps and its survivors
    outlive retirement (#232)."""

    def test_failed_scraper_still_records_its_stem(self, monkeypatch):
        recorded: list[dict] = []
        monkeypatch.setattr(rs, "record_source_id", recorded.append)

        class FailedRun:
            returncode = 1
            stdout = ""
            stderr = "boom"

        monkeypatch.setattr(rs.subprocess, "run", lambda *a, **k: FailedRun())

        row = _row()
        failures = rs.run_rows("bloomington", [row], "3")

        assert failures == 1
        assert recorded == [row]


class TestScraperTimeoutSetting:
    """A bad override must not abort the run before any scraper starts."""

    def test_unset_uses_the_default(self, monkeypatch):
        monkeypatch.delenv("SCRAPER_TIMEOUT_SECONDS", raising=False)
        assert rs.scraper_timeout_seconds() == rs.DEFAULT_SCRAPER_TIMEOUT_SECONDS

    def test_blank_uses_the_default(self, monkeypatch):
        monkeypatch.setenv("SCRAPER_TIMEOUT_SECONDS", "")
        assert rs.scraper_timeout_seconds() == rs.DEFAULT_SCRAPER_TIMEOUT_SECONDS

    def test_invalid_uses_the_default(self, monkeypatch):
        monkeypatch.setenv("SCRAPER_TIMEOUT_SECONDS", "soon")
        assert rs.scraper_timeout_seconds() == rs.DEFAULT_SCRAPER_TIMEOUT_SECONDS

    def test_a_number_overrides_the_default(self, monkeypatch):
        monkeypatch.setenv("SCRAPER_TIMEOUT_SECONDS", "42.5")
        assert rs.scraper_timeout_seconds() == 42.5

    def test_unusable_numbers_use_the_default(self, monkeypatch):
        for value in ("nan", "inf", "-1", "0"):
            monkeypatch.setenv("SCRAPER_TIMEOUT_SECONDS", value)
            assert rs.scraper_timeout_seconds() == rs.DEFAULT_SCRAPER_TIMEOUT_SECONDS, value


class TestRunRowsTimeout:
    """A Source that outlives the per-run limit is a failure, not a quiet Source.

    ADR 0018: the run is killed and reported failed, its source id is recorded,
    and it stays out of the ran-source manifest so the loader keeps its rows.
    """

    def test_timed_out_scraper_fails_and_the_next_row_still_runs(
        self, tmp_path, monkeypatch, capsys
    ):
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        recorded: list[dict] = []
        monkeypatch.setattr(rs, "record_source_id", recorded.append)

        ok_path = tmp_path / "cities" / "bloomington" / "ok.ics"
        ok_path.parent.mkdir(parents=True)
        slow = _row(
            id=1,
            name="Slow",
            scraper_cmd=(
                "python -c 'import time; print(\"Fetching page 3\", flush=True); time.sleep(2)'"
            ),
        )
        ok = _row(
            id=2,
            name="OK",
            url="cities/bloomington/ok.ics",
            scraper_cmd=(
                'python -c "from pathlib import Path; '
                "Path('cities/bloomington/ok.ics').write_text("
                "'BEGIN:VCALENDAR\\r\\nEND:VCALENDAR\\r\\n')\""
            ),
        )

        failures = rs.run_rows("bloomington", [slow, ok], "3", timeout_seconds=0.2)

        assert failures == 1
        assert [row["name"] for row in recorded] == ["Slow", "OK"]
        # The timed-out row keeps its old rows; only the successful run counts.
        assert (ok_path.parent / "ran_sources.txt").read_text() == "ok\n"
        assert ok_path.exists()
        # TimeoutExpired.stdout is bytes even with text=True; the log must not
        # print a b'...' literal in the place a human reads to diagnose it.
        out = capsys.readouterr().out
        assert "Fetching page 3" in out
        assert "b'Fetching" not in out

    def test_invalid_output_bytes_do_not_abort_the_run(self, tmp_path, monkeypatch):
        """A scraper's bad encoding must not stop the remaining rows."""
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        monkeypatch.setattr(rs, "record_source_id", lambda row: None)
        child = tmp_path / "bad_output.py"
        child.write_text(
            "import sys, time\n"
            "sys.stdout.buffer.write(b'\\xff\\xfe hello')\n"
            "sys.stdout.flush()\n"
            "time.sleep(5)\n"
        )
        bad = _row(id=1, name="BadBytes", scraper_cmd=f"{sys.executable} {child}")
        ok_path = tmp_path / "cities" / "bloomington" / "ok.ics"
        ok_path.parent.mkdir(parents=True)
        ok = _row(
            id=2,
            name="OK",
            url="cities/bloomington/ok.ics",
            scraper_cmd=(
                'python -c "from pathlib import Path; '
                "Path('cities/bloomington/ok.ics').write_text("
                "'BEGIN:VCALENDAR\\r\\nEND:VCALENDAR\\r\\n')\""
            ),
        )

        failures = rs.run_rows("bloomington", [bad, ok], "3", timeout_seconds=0.2)

        assert failures == 1
        assert ok_path.exists(), "the row after the bad-encoding scraper did not run"

    def test_a_timeout_kills_the_scraper_s_children(self, tmp_path, monkeypatch):
        """A child fetch must not outlive the run that spawned it."""
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        monkeypatch.setattr(rs, "record_source_id", lambda row: None)
        marker = tmp_path / "child-survived"
        script = tmp_path / "spawn_child.py"
        script.write_text(
            "import subprocess, sys, time\n"
            "subprocess.Popen(['bash', '-c', f'sleep 0.6; echo alive > {sys.argv[1]}'])\n"
            "time.sleep(5)\n"
        )
        slow = _row(
            id=1,
            name="Spawner",
            scraper_cmd=f"{sys.executable} {script} {marker}",
        )

        failures = rs.run_rows("bloomington", [slow], "3", timeout_seconds=0.2)
        time.sleep(1.0)

        assert failures == 1
        assert not marker.exists(), "a child of the timed-out scraper survived"


class TestRecordRanIfSuccess:
    """Only a clean exit with a real calendar marks a source as ran (#233)."""

    def _calendar(self, tmp_path, body="BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"):
        out = tmp_path / "cities" / "bloomington" / "iu_events.ics"
        out.parent.mkdir(parents=True)
        out.write_text(body)
        return out

    def test_clean_exit_with_calendar_is_recorded(self, tmp_path, monkeypatch):
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        out = self._calendar(tmp_path)

        rs.record_ran_if_success(_row(), 0)

        assert (out.parent / "ran_sources.txt").read_text() == "iu_events\n"

    def test_nonzero_exit_is_not_recorded(self, tmp_path, monkeypatch):
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        out = self._calendar(tmp_path)

        rs.record_ran_if_success(_row(), 1)

        assert not (out.parent / "ran_sources.txt").exists()

    def test_missing_output_is_not_recorded(self, tmp_path, monkeypatch):
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        out = self._calendar(tmp_path)
        out.unlink()

        rs.record_ran_if_success(_row(), 0)

        assert not (out.parent / "ran_sources.txt").exists()

    def test_block_page_is_not_recorded(self, tmp_path, monkeypatch):
        """A 200 HTML body is a failed source, not a quiet one."""
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        out = self._calendar(tmp_path, body="<html>Access denied</html>")

        rs.record_ran_if_success(_row(), 0)

        assert not (out.parent / "ran_sources.txt").exists()

    def test_truncated_calendar_is_not_recorded(self, tmp_path, monkeypatch):
        """A calendar that opens but never closes is a failed source."""
        monkeypatch.setattr(rs, "ROOT", tmp_path)
        out = self._calendar(tmp_path, body="BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n")

        rs.record_ran_if_success(_row(), 0)

        assert not (out.parent / "ran_sources.txt").exists()
