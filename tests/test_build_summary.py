#!/usr/bin/env python3
"""Tests for the Generate Calendar run summary.

The summary is the glance layer over a build: status, volume, and the sources
that need attention. It reads only the per-city report slices (`report.py`
output) and the workflow's `steps` JSON, so these tests drive the script the way
the workflow does — as a process — and assert on the markdown it appends.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "build_summary.py"


def _slice(*, problems=(), feeds=None, watching=(), build=None):
    return {
        "city": "bloomington",
        "generated": "2026-11-29T04:33:56+00:00",
        "build": build
        or {
            "generated": "2026-11-29T04:33:56+00:00",
            "total_events": 5931,
            "prev_total_events": 6160,
            "delta": -229,
        },
        "problems": list(problems),
        "watching": list(watching),
        "silent_feeds": [],
        "new_errors": [],
        "ongoing_errors": [],
        "tz_anomalies": [],
        "recent_anomalies": [],
        "detail": {"feeds": feeds or {}},
    }


def _feed(content="ok", count=3, history=None, checked=True):
    return {
        "count": count,
        "error": None,
        "content": content,
        "checked": checked,
        "history": history or [],
    }


def _write_slice(root: Path, city: str, data: dict) -> Path:
    report_dir = root / "report"
    (report_dir / city).mkdir(parents=True, exist_ok=True)
    (report_dir / city / "report.json").write_text(json.dumps(data), encoding="utf-8")
    return report_dir


def _steps(**outcomes):
    """A `toJSON(steps)` lookalike: outcome may differ from conclusion."""
    return {
        key: {
            "outcome": outcome,
            "conclusion": "failure" if outcome == "failure" else "success",
        }
        for key, outcome in outcomes.items()
    }


def _run(
    tmp_path,
    report_dir,
    *,
    cities="bloomington",
    steps=None,
    skipped=False,
    started=None,
    now=None,
    summary_file=None,
    job_status=None,
):
    summary = summary_file or tmp_path / "summary.md"
    env = {
        **os.environ,
        "CITIES": cities,
        "STEPS_JSON": json.dumps(steps or _steps()),
        "SCRAPERS_SKIPPED": "true" if skipped else "false",
    }
    if started is not None:
        env["BUILD_STARTED_EPOCH"] = str(started)
    if job_status is not None:
        env["JOB_STATUS"] = job_status
    argv = [
        sys.executable,
        str(SCRIPT),
        "--report-dir",
        str(report_dir),
        "--summary-file",
        str(summary),
    ]
    if now is not None:
        argv += ["--now-epoch", str(now)]
    result = subprocess.run(argv, env=env, capture_output=True, text=True)
    return result, summary.read_text(encoding="utf-8") if summary.exists() else ""


def test_clean_build_summarizes_cities_and_events(tmp_path):
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(feeds={"feed_a": _feed("ok"), "feed_b": _feed("quiet", count=0)}),
    )

    result, text = _run(tmp_path, report_dir)

    assert result.returncode == 0, result.stderr
    assert "## Generate Calendar build — ✅ success" in text
    assert "**Events:** 5,931 (-229)" in text
    assert "| bloomington | 5,931 | -229 | 1 | 1 | 0 |" in text
    assert "No sources need attention this build." in text
    assert "### Needs attention" not in text


def test_new_error_and_no_calendar_merge_into_one_row(tmp_path):
    """One root cause is one row, with the specific message and the absence age."""
    problems = [
        {
            "severity": 1,
            "kind": "new_error",
            "title": "New error: buskirk_chumley",
            "detail": "RuntimeError: SiteGround captcha challenge returned",
            "feed": "buskirk_chumley",
        },
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "buskirk_chumley produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "buskirk_chumley",
        },
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=problems,
            feeds={
                "buskirk_chumley": _feed(
                    "no_calendar",
                    count=0,
                    history=[
                        {"date": "2026-11-20", "count": 5},
                        {"date": "2026-11-21", "count": 0, "error": "no calendar produced"},
                        {"date": "2026-11-29", "count": 0, "error": "no calendar produced"},
                    ],
                )
            },
        ),
    )

    result, text = _run(tmp_path, report_dir)

    assert result.returncode == 0, result.stderr
    assert "### Needs attention (1)" in text
    assert text.count("| `buskirk_chumley` |") == 1
    row = next(line for line in text.splitlines() if "`buskirk_chumley`" in line)
    assert "New error · no calendar" in row
    assert "2026-11-21" in row
    assert "SiteGround" in row
    assert "no .ics was produced" not in row


def test_chronic_problem_is_ongoing_not_attention(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "old_source produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "old_source",
        }
    ]
    history = [
        {"date": "2026-11-01", "count": 0, "error": "no calendar produced"},
        {"date": "2026-11-29", "count": 0, "error": "no calendar produced"},
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=problems,
            feeds={"old_source": _feed("no_calendar", count=0, history=history)},
        ),
    )

    _, text = _run(tmp_path, report_dir)

    assert "### Needs attention" not in text
    assert "### Ongoing (1)" in text
    assert "<details>" in text
    assert "| `old_source` | no calendar | 2026-11-01 |" in text
    # Chronic-only problems stay green: a daily yellow would stop being read.
    assert "## Generate Calendar build — ✅ success" in text


def test_failed_phase_sets_failed_status_and_appears_inline(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    steps = _steps(upload="failure", archive="skipped")
    steps["upload"]["conclusion"] = "failure"

    _, text = _run(tmp_path, report_dir, steps=steps)

    assert "## Generate Calendar build — ❌ failed" in text
    assert "❌ **Upload events to Supabase** failed." in text
    assert "| Upload events to Supabase | ❌ failure |" in text
    assert "| Push build artifacts to archive | ⏭️ skipped |" in text
    # The full table is behind a disclosure; the inline line is the glance.
    assert text.index("<details>") < text.index("| Upload events to Supabase |")


def test_continue_on_error_scraper_failure_is_a_warning(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    steps = _steps(scrapers="failure")
    # continue-on-error: the step failed but the job carried on.
    steps["scrapers"]["conclusion"] = "success"

    _, text = _run(tmp_path, report_dir, steps=steps)

    assert "## Generate Calendar build — ⚠️ success with warnings" in text
    assert "⚠️ **Run scrapers** failed, and the build continued." in text
    assert "| Run scrapers | ❌ failure |" in text


def test_missing_report_slice_says_health_is_unknown(tmp_path):
    (tmp_path / "report" / "bloomington").mkdir(parents=True)

    result, text = _run(tmp_path, tmp_path / "report")

    assert result.returncode == 0, result.stderr
    assert "The feed health report was not generated this build" in text
    assert "| City | Events |" not in text
    assert "## Generate Calendar build — ✅ success" in text


def test_regenerate_only_marks_scrapers_skipped(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())

    _, text = _run(tmp_path, report_dir, skipped=True)

    assert "Scrapers were skipped" in text


def test_duration_is_reported(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())

    _, text = _run(tmp_path, report_dir, started=1000, now=2122)

    assert "**Duration:** 18m 42s" in text


def test_summary_appends_to_existing_content(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    summary = tmp_path / "summary.md"
    summary.write_text("bloomington: 0 new, 0 present, 0 errors\n", encoding="utf-8")

    _, text = _run(tmp_path, report_dir, summary_file=summary)

    assert text.startswith("bloomington: 0 new, 0 present, 0 errors\n")
    assert "## Generate Calendar build" in text


def test_pipe_in_error_does_not_break_the_row(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "new_error",
            "title": "New error: feed_a",
            "detail": "HTTP 403 | blocked",
            "feed": "feed_a",
        }
    ]
    report_dir = _write_slice(tmp_path, "bloomington", _slice(problems=problems))

    _, text = _run(tmp_path, report_dir)

    row = next(line for line in text.splitlines() if "`feed_a`" in line)
    assert "HTTP 403 \\| blocked" in row


def test_newly_silent_uses_the_silence_date(tmp_path):
    problems = [
        {
            "severity": 2,
            "kind": "newly_silent",
            "title": "feed_a went silent",
            "detail": "was 9 events on 2026-11-15",
            "feed": "feed_a",
        }
    ]
    data = _slice(problems=problems)
    data["silent_feeds"] = [
        {
            "feed": "feed_a",
            "was": 9,
            "was_date": "2026-11-15",
            "silent_since": "2026-11-16",
            "content": "quiet",
        }
    ]
    report_dir = _write_slice(tmp_path, "bloomington", data)

    _, text = _run(tmp_path, report_dir)

    row = next(line for line in text.splitlines() if "`feed_a`" in line)
    assert "| 2026-11-16 |" in row
    assert "was 9 events on 2026-11-15" in row


def test_drop_row_keeps_the_anomaly_message(tmp_path):
    problems = [
        {
            "severity": 2,
            "kind": "drop",
            "title": "slow: Events dropped 60% (10 → 4)",
            "detail": "2026-11-25",
            "feed": "slow",
        }
    ]
    report_dir = _write_slice(tmp_path, "bloomington", _slice(problems=problems))

    _, text = _run(tmp_path, report_dir)

    row = next(line for line in text.splitlines() if "`slow`" in line)
    assert "Events dropped 60% (10 → 4)" in row
    assert row.count("2026-11-25") == 1


def test_corrupt_slice_still_writes_a_note_and_the_phases(tmp_path):
    (tmp_path / "report" / "bloomington").mkdir(parents=True)
    (tmp_path / "report" / "bloomington" / "report.json").write_text("[1, 2]", encoding="utf-8")
    steps = _steps(upload="failure")
    steps["upload"]["conclusion"] = "failure"

    result, text = _run(tmp_path, tmp_path / "report", steps=steps)

    assert result.returncode == 0, result.stderr
    assert "The build summary failed to render" in text
    assert "| Upload events to Supabase | ❌ failure |" in text


def test_partial_missing_slice_is_named(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())

    _, text = _run(tmp_path, report_dir, cities="bloomington,santarosa")

    assert "No health data for: santarosa" in text


def test_source_absent_only_this_build_is_attention(tmp_path):
    """A source that worked last build and produced nothing now is new, not chronic."""
    problems = [
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "feed_a produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "feed_a",
        }
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=problems,
            feeds={
                "feed_a": _feed(
                    "no_calendar",
                    count=0,
                    history=[
                        {"date": "2026-11-28", "count": 4},
                        {"date": "2026-11-29", "count": 0, "error": "no calendar produced"},
                    ],
                )
            },
        ),
    )

    _, text = _run(tmp_path, report_dir)

    assert "### Needs attention (1)" in text
    assert "### Ongoing" not in text
    row = next(line for line in text.splitlines() if "`feed_a`" in line)
    assert "| 2026-11-29 |" in row


def test_watching_quiet_sources_are_counted(tmp_path):
    data = _slice(watching=[{"feed": "a"}, {"feed": "b"}])
    report_dir = _write_slice(tmp_path, "bloomington", data)
    _, plural = _run(tmp_path, report_dir)

    data["watching"] = [{"feed": "a"}]
    report_dir = _write_slice(tmp_path, "bloomington", data)
    _, singular = _run(tmp_path, report_dir)

    assert "**Watching:** 2 quiet sources" in plural
    assert "**Watching:** 1 quiet source (no action)" in singular


def test_cancelled_run_is_not_reported_as_success(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    steps = {"archive": {"outcome": "cancelled", "conclusion": "cancelled"}}

    _, text = _run(tmp_path, report_dir, steps=steps)

    assert "## Generate Calendar build — ⚠️ cancelled" in text
    assert "✅ success" not in text
    assert "⚠️ **Push build artifacts to archive** was cancelled." in text


def test_skipped_phases_are_named_inline(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    steps = _steps(scrapers="skipped", rss="skipped")

    _, text = _run(tmp_path, report_dir, steps=steps)

    assert "⏭️ Skipped: Run scrapers, Generate RSS feeds." in text


def test_ongoing_error_merges_with_its_source_row(tmp_path):
    """report.py leaves ongoing errors without a feed; the title still names it."""
    problems = [
        {
            "severity": 1,
            "kind": "broken_feed",
            "title": "feed_a is serving html, not ICS",
            "detail": "2 future events in a file that is not a usable calendar",
            "feed": "feed_a",
        },
        {
            "severity": 3,
            "kind": "ongoing_error",
            "title": "Ongoing error: feed_a",
            "detail": "HTTP 500",
        },
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(problems=problems, feeds={"feed_a": _feed("not_ics:html", count=2)}),
    )

    _, text = _run(tmp_path, report_dir)

    assert text.count("| `feed_a` |") == 1
    row = next(line for line in text.splitlines() if "`feed_a`" in line)
    assert "broken content · ongoing error" in row


def test_worst_severity_first_across_cities(tmp_path):
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=[
                {
                    "severity": 3,
                    "kind": "tz_anomaly",
                    "title": "slow: 1/2 events at suspicious hours",
                    "detail": "likely a -4h offset error",
                    "feed": "slow",
                }
            ]
        ),
    )
    _write_slice(
        tmp_path,
        "davis",
        _slice(
            problems=[
                {
                    "severity": 1,
                    "kind": "no_calendar",
                    "title": "davis_old produced no calendar",
                    "detail": "no .ics was produced this build (scraper or download failed)",
                    "feed": "davis_old",
                }
            ],
            feeds={
                "davis_old": _feed(
                    "no_calendar",
                    count=0,
                    history=[
                        {"date": "2026-11-01", "count": 0, "error": "no calendar produced"},
                        {"date": "2026-11-29", "count": 0, "error": "no calendar produced"},
                    ],
                )
            },
        ),
    )

    _, text = _run(tmp_path, report_dir, cities="bloomington,davis")

    assert text.index("`davis/davis_old`") < text.index("`bloomington/slow`")


def test_partial_missing_slice_keeps_city_prefixes(tmp_path):
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=[
                {
                    "severity": 1,
                    "kind": "new_error",
                    "title": "New error: feed_a",
                    "detail": "HTTP 403",
                    "feed": "feed_a",
                }
            ]
        ),
    )

    _, text = _run(tmp_path, report_dir, cities="bloomington,santarosa")

    assert "`bloomington/feed_a`" in text


def test_job_failure_wins_over_successful_phases(tmp_path):
    """An id-less step (deps, restore) can fail while every labelled phase is skipped."""
    report_dir = _write_slice(tmp_path, "bloomington", _slice())

    _, text = _run(tmp_path, report_dir, steps=_steps(), job_status="failure")

    assert "## Generate Calendar build — ❌ failed" in text


def test_job_cancelled_wins_over_successful_phases(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())

    _, text = _run(tmp_path, report_dir, steps=_steps(), job_status="cancelled")

    assert "## Generate Calendar build — ⚠️ cancelled" in text


def test_ongoing_error_merges_through_a_display_name_alias(tmp_path):
    """A display name ("Upland Brewing") must resolve to the stem (uplandbeer)."""
    problems = [
        {
            "severity": 1,
            "kind": "broken_feed",
            "title": "uplandbeer is serving html, not ICS",
            "detail": "0 future events in a file that is not a usable calendar",
            "feed": "uplandbeer",
            "repro": {
                "display": "Upland Brewing",
                "source": "https://uplandbeer.com",
                "command": None,
            },
        },
        {
            "severity": 3,
            "kind": "ongoing_error",
            "title": "Ongoing error: Upland Brewing",
            "detail": "HTTP 500",
        },
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(problems=problems, feeds={"uplandbeer": _feed("not_ics:html", count=0)}),
    )

    _, text = _run(tmp_path, report_dir)

    assert text.count("`uplandbeer`") == 1
    row = next(line for line in text.splitlines() if "`uplandbeer`" in line)
    assert "broken content · ongoing error" in row


def test_new_problem_promotes_a_successful_headline(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "new_error",
            "title": "New error: feed_a",
            "detail": "HTTP 403",
            "feed": "feed_a",
        }
    ]
    report_dir = _write_slice(tmp_path, "bloomington", _slice(problems=problems))

    _, text = _run(tmp_path, report_dir, steps=_steps())

    assert "## Generate Calendar build — ⚠️ success with warnings" in text


def test_partial_missing_delta_keeps_the_aggregate_unknown(tmp_path):
    report_dir = _write_slice(tmp_path, "bloomington", _slice())
    _write_slice(
        tmp_path,
        "davis",
        _slice(build={"generated": "2026-11-29T04:33:56+00:00", "total_events": 10}),
    )

    _, text = _run(tmp_path, report_dir, cities="bloomington,davis")

    assert "**Events:** 5,941 (—)" in text


def test_absence_that_started_before_this_build_is_ongoing(tmp_path):
    """A skipped scraper keeps its previous no-calendar history; it is not new."""
    problems = [
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "feed_a produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "feed_a",
        }
    ]
    data = _slice(
        problems=problems,
        feeds={
            "feed_a": _feed(
                "no_calendar",
                count=0,
                history=[
                    {"date": "2026-11-29", "count": 0, "error": "no calendar produced"},
                ],
            )
        },
    )
    # Today's build skipped the scrapers, so no entry was added for today.
    data["generated"] = "2026-11-30T04:33:56+00:00"
    report_dir = _write_slice(tmp_path, "bloomington", data)

    _, text = _run(tmp_path, report_dir, skipped=True)

    assert "### Needs attention" not in text
    assert "### Ongoing (1)" in text
    assert "## Generate Calendar build — ✅ success" in text


def test_broken_feed_needs_attention_even_without_an_age(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "broken_feed",
            "title": "feed_a is serving html, not ICS",
            "detail": "0 future events in a file that is not a usable calendar",
            "feed": "feed_a",
        }
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(problems=problems, feeds={"feed_a": _feed("not_ics:html", count=0)}),
    )

    _, text = _run(tmp_path, report_dir)

    assert "### Needs attention (1)" in text
    assert "### Ongoing" not in text
    assert "## Generate Calendar build — ⚠️ success with warnings" in text


def test_retained_failure_for_a_skipped_scraper_stays_ongoing(tmp_path):
    """regenerate_only keeps a skipped scraper's broken body, but did not judge it."""
    problems = [
        {
            "severity": 1,
            "kind": "broken_feed",
            "title": "feed_a is serving html, not ICS",
            "detail": "0 future events in a file that is not a usable calendar",
            "feed": "feed_a",
        }
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(
            problems=problems,
            feeds={"feed_a": _feed("not_ics:html", count=0, checked=False)},
        ),
    )

    _, text = _run(tmp_path, report_dir, skipped=True)

    assert "### Needs attention" not in text
    assert "### Ongoing (1)" in text
    assert "## Generate Calendar build — ✅ success" in text


def test_tz_anomaly_resolves_its_source_before_the_colon(tmp_path):
    """A tz anomaly title is "<source>: <message>"; the source is the prefix."""
    problems = [
        {
            "severity": 3,
            "kind": "tz_anomaly",
            "title": "Upland Brewing: 2/10 events at suspicious hours",
            "detail": "likely a -4h offset error",
            "feed": None,
        },
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "uplandbeer produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "uplandbeer",
            "repro": {
                "display": "Upland Brewing",
                "source": "python x.py",
                "command": "python x.py",
            },
        },
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(problems=problems, feeds={"uplandbeer": _feed("no_calendar", count=0)}),
    )

    _, text = _run(tmp_path, report_dir)

    assert text.count("`uplandbeer`") == 1
    row = next(line for line in text.splitlines() if "`uplandbeer`" in line)
    assert "no calendar · tz anomaly" in row


def test_unresolved_errors_merge_on_the_source_label(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "new_error",
            "title": "New error: Upland Brewing",
            "detail": "HTTP 403",
            "feed": None,
        },
        {
            "severity": 3,
            "kind": "ongoing_error",
            "title": "Ongoing error: Upland Brewing",
            "detail": "HTTP 500",
        },
    ]
    report_dir = _write_slice(tmp_path, "bloomington", _slice(problems=problems))

    _, text = _run(tmp_path, report_dir)

    assert text.count("| Upland Brewing |") == 1
    row = next(line for line in text.splitlines() if "Upland Brewing" in line)
    assert "New error · ongoing error" in row


def test_ongoing_error_detail_beats_the_generic_no_calendar_text(tmp_path):
    problems = [
        {
            "severity": 1,
            "kind": "no_calendar",
            "title": "feed_a produced no calendar",
            "detail": "no .ics was produced this build (scraper or download failed)",
            "feed": "feed_a",
        },
        {
            "severity": 3,
            "kind": "ongoing_error",
            "title": "Ongoing error: feed_a",
            "detail": "HTTP 403 from upstream",
        },
    ]
    report_dir = _write_slice(
        tmp_path,
        "bloomington",
        _slice(problems=problems, feeds={"feed_a": _feed("no_calendar", count=0)}),
    )

    _, text = _run(tmp_path, report_dir)

    row = next(line for line in text.splitlines() if "`feed_a`" in line)
    assert "HTTP 403 from upstream" in row
    assert "no .ics was produced" not in row
