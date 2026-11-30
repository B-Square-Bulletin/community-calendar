#!/usr/bin/env python3
"""Render the Generate Calendar run summary into the job summary.

The workflow's final step runs this after the archive push. It reads the
per-city health-report slices stashed before the archive step cleans the
worktree, plus GitHub's `toJSON(steps)` context, and appends a markdown page:
status, per-city volume, the sources that need attention, and phase outcomes.

A summary must never fail the build: an internal failure is reported on stderr
and exits 0 rather than adding a second red step to an already-red run.
"""

import argparse
import json
import os
import re
import time
import traceback
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_REPORT_DIR = SCRIPT_DIR.parent / "report"

# report.py owns this marker; the absence age is read back off it.
NO_CALENDAR_ERROR = "no calendar produced"

SCRAPERS_SKIPPED_NOTE = (
    "Scrapers were skipped (`regenerate_only`), so scraper sources are not judged this build."
)

# Kinds with recency semantics belong in "Needs attention"; the rest are the
# chronic state of the source and stay collapsed under "Ongoing".
ATTENTION_KINDS = {"new_error", "broken_feed", "newly_silent", "drop"}
KIND_LABELS = {
    "new_error": "New error",
    "broken_feed": "broken content",
    "no_calendar": "no calendar",
    "newly_silent": "newly silent",
    "drop": "event drop",
    "tz_anomaly": "tz anomaly",
    "ongoing_error": "ongoing error",
}
# Most specific message wins when one source has several kinds.
KIND_PRIORITY = [
    "new_error",
    "broken_feed",
    "no_calendar",
    "newly_silent",
    "drop",
    "tz_anomaly",
    "ongoing_error",
]
# The row label follows KIND_PRIORITY; the Detail column prefers a logged cause
# over the generic no-calendar sentence.
DETAIL_PRIORITY = [
    "new_error",
    "ongoing_error",
    "broken_feed",
    "tz_anomaly",
    "no_calendar",
    "newly_silent",
    "drop",
]


def load_slices(report_dir: Path, cities: list[str]) -> tuple[dict[str, dict], list[str]]:
    """Read `report/<city>/report.json` slices; return them and any that are missing."""
    if not cities and report_dir.is_dir():
        cities = sorted(p.parent.name for p in report_dir.glob("*/report.json"))
    slices, missing = {}, []
    for city in cities:
        path = report_dir / city / "report.json"
        try:
            slices[city] = json.loads(path.read_text(encoding="utf-8"))
        except OSError:
            missing.append(city)
        except ValueError:
            missing.append(city)
    return slices, missing


def slice_feeds(slice_: dict) -> dict:
    return (slice_.get("detail") or {}).get("feeds") or {}


def source_counts(slice_: dict) -> dict:
    feeds = slice_feeds(slice_)
    return {
        "ok": sum(1 for f in feeds.values() if f.get("content") == "ok"),
        "quiet": sum(1 for f in feeds.values() if f.get("content") == "quiet"),
    }


def total_metric(slices: dict[str, dict], key: str):
    """The sum across cities, or None when any city's value is unknown.

    A missing value is not zero: report.py omits `delta` on a city's first
    build, and summing the rest would report a partial change as the total.
    """
    values = [(s.get("build") or {}).get(key) for s in slices.values()]
    if not values:
        return None
    total = 0
    for value in values:
        if value is None:
            return None
        total += value
    return total


def fmt_int(value) -> str:
    return f"{value:,}" if isinstance(value, int) else "—"


def fmt_delta(value) -> str:
    if not isinstance(value, int):
        return "—"
    return f"+{value:,}" if value > 0 else f"{value:,}"


def fmt_duration(seconds) -> str:
    seconds = max(0, int(seconds))
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours}h {minutes:02d}m {secs:02d}s"
    if minutes:
        return f"{minutes}m {secs:02d}s"
    return f"{secs}s"


def escape_cell(text) -> str:
    return (text or "").replace("|", "\\|").replace("\n", "<br>").strip()


def no_calendar_streak(slice_: dict, feed: str) -> list[dict]:
    """The contiguous run of failed builds at the end of a feed's history."""
    history = (slice_feeds(slice_).get(feed) or {}).get("history") or []
    run = []
    for entry in reversed(history):
        if entry.get("count") == 0 and entry.get("error") == NO_CALENDAR_ERROR:
            run.append(entry)
        else:
            break
    return list(reversed(run))


def absence_since(slice_: dict, feed: str):
    """First date of the current no-calendar run, from the feed's history."""
    streak = no_calendar_streak(slice_, feed)
    return streak[0].get("date") if streak else None


def absence_is_new(slice_: dict, feed: str) -> bool:
    """True when the absence started in this build, so it is new, not chronic.

    A skipped scraper keeps its previous no-calendar history and gets no entry
    for today, so a one-entry streak alone is not proof of a new failure.
    """
    streak = no_calendar_streak(slice_, feed)
    generated = str(slice_.get("generated") or "")[:10]
    return len(streak) == 1 and bool(generated) and streak[0].get("date") == generated


def silent_since(slice_: dict, feed: str):
    for entry in slice_.get("silent_feeds") or []:
        if entry.get("feed") == feed:
            return entry.get("silent_since")
    return None


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (text or "").lower())


def title_message(title: str) -> str:
    """The text after the "<source>: " prefix report.py puts on problem titles."""
    return title.split(":", 1)[1].strip() if ":" in title else ""


def source_from_title(problem: dict) -> str:
    """The source name a problem title carries.

    `new_error`/`ongoing_error` titles are "New error: <source>"; a
    `tz_anomaly` title is "<source>: <message>".
    """
    title = problem.get("title") or ""
    if problem.get("kind") == "tz_anomaly":
        return title.split(":", 1)[0].strip()
    return title_message(title)


def is_checked(slice_: dict, feed: str) -> bool:
    """False when this build skipped the source (regenerate_only scrapers)."""
    return (slice_feeds(slice_).get(feed) or {}).get("checked", True)


def problem_aliases(slice_: dict) -> dict[str, str]:
    """Normalized display name -> stem, from the problems that carry repro data."""
    aliases = {}
    for problem in slice_.get("problems") or []:
        display = (problem.get("repro") or {}).get("display")
        feed = problem.get("feed")
        if feed and display:
            aliases.setdefault(_norm(display), feed)
    return aliases


def resolve_feed(slice_: dict, problem: dict, aliases: dict[str, str]):
    """Match a feedless problem (ongoing errors) back to its source stem.

    report.py emits `ongoing_error` with no `feed`, only a title like
    "Ongoing error: <source>", so one source would otherwise get two rows.
    The title may be a display name, so fall back to the stems' repro displays.
    """
    if problem.get("feed"):
        return problem["feed"]
    name = source_from_title(problem)
    if not name:
        return None
    norm = _norm(name)
    return next((stem for stem in slice_feeds(slice_) if _norm(stem) == norm), None) or aliases.get(
        norm
    )


def group_sort_key(group: dict):
    return (group["severity"], str(group["feed"] or group["label"] or group["title"]))


def group_problems(slice_: dict) -> list[dict]:
    """One group per source, so a single failure cannot count twice."""
    groups: dict[str, dict] = {}
    aliases = problem_aliases(slice_)
    for problem in slice_.get("problems") or []:
        feed = resolve_feed(slice_, problem, aliases)
        source = source_from_title(problem)
        group = groups.setdefault(
            feed or (_norm(source) if source else None) or problem.get("title"),
            {
                "feed": feed,
                "title": problem.get("title"),
                "label": source or problem.get("title"),
                "kinds": set(),
                "severity": 9,
                "details": {},
                "since": None,
            },
        )
        kind = problem.get("kind")
        group["kinds"].add(kind)
        group["severity"] = min(group["severity"], problem.get("severity") or 9)

        detail = problem.get("detail") or ""
        if kind == "drop":
            # report.py keeps the anomaly message in the title; its detail is
            # only the date, which the Since column already shows.
            title = problem.get("title") or ""
            detail = title.split(": ", 1)[1] if ": " in title else detail
        group["details"].setdefault(kind, detail)

        since = None
        if kind == "no_calendar" and feed:
            since = absence_since(slice_, feed)
        elif kind == "newly_silent" and feed:
            since = silent_since(slice_, feed)
        elif kind == "drop":
            since = problem.get("detail")
        if since and (group["since"] is None or since < group["since"]):
            group["since"] = since

    for group in groups.values():
        group["kinds"] = sorted(
            group["kinds"], key=lambda k: KIND_PRIORITY.index(k) if k in KIND_PRIORITY else 99
        )
        group["detail"] = next(
            (group["details"][k] for k in DETAIL_PRIORITY if group["details"].get(k)), ""
        )
        group["attention"] = any(k in ATTENTION_KINDS for k in group["kinds"])
        # A source that worked last build and produced nothing now is new too,
        # even though `no_calendar` carries no new/ongoing marker of its own.
        if not group["attention"] and group["feed"] and "no_calendar" in group["kinds"]:
            group["attention"] = absence_is_new(slice_, group["feed"])
        # A retained failure from a source this build skipped is not news.
        if group["attention"] and group["feed"] and not is_checked(slice_, group["feed"]):
            group["attention"] = False

    return sorted(groups.values(), key=group_sort_key)


def problem_row(city: str, group: dict, multi_city: bool) -> str:
    source = group["feed"]
    if source and multi_city:
        source = f"{city}/{source}"
    label = f"`{source}`" if source else escape_cell(group["label"] or group["title"])
    kinds = " · ".join(KIND_LABELS.get(kind, kind) for kind in group["kinds"])
    return f"| {label} | {kinds} | {group['since'] or '—'} | {escape_cell(group['detail'])} |"


TABLE_HEAD = [
    "| Source | Problem | Since | Detail |",
    "| --- | --- | --- | --- |",
]

STEP_LABELS = {
    "locations": "Determine locations",
    "pending_feeds": "Process pending feeds",
    "scrapers": "Run scrapers",
    "download": "Download live feeds",
    "feeds_export": "Export feeds.txt",
    "combine": "Combine ICS files",
    "cities_json": "Generate cities.json",
    "convert": "Convert ICS to JSON",
    "rss": "Generate RSS feeds",
    "classify": "Classify events",
    "report": "Generate feed health report",
    "prodid": "Generate PRODID report",
    "validate": "Validate pipeline output",
    "upload": "Upload events to Supabase",
    "refresh": "Refresh deduplicated events",
    "guard": "Guard the build worktree",
    "archive": "Push build artifacts to archive",
}
OUTCOME_ICONS = {"success": "✅", "failure": "❌", "skipped": "⏭️", "cancelled": "⚠️"}


def ordered_steps(steps: dict) -> list[tuple[str, dict]]:
    """Known phases in pipeline order, then any unknown id so nothing vanishes."""
    known = [(step_id, steps[step_id] or {}) for step_id in STEP_LABELS if step_id in steps]
    extra = [
        (step_id, steps[step_id] or {}) for step_id in sorted(steps) if step_id not in STEP_LABELS
    ]
    return known + extra


def phase_section(steps: dict) -> list[str]:
    if not steps:
        return []
    failed, warned, cancelled = step_outcomes(steps)
    skipped = [
        step_id
        for step_id, step in ordered_steps(steps)
        if step.get("outcome") == "skipped" and step.get("conclusion") != "failure"
    ]
    lines = ["### Phases", ""]
    for step_id in failed:
        lines.append(f"❌ **{STEP_LABELS.get(step_id, step_id)}** failed.")
    for step_id in cancelled:
        lines.append(f"⚠️ **{STEP_LABELS.get(step_id, step_id)}** was cancelled.")
    for step_id in warned:
        lines.append(f"⚠️ **{STEP_LABELS.get(step_id, step_id)}** failed, and the build continued.")
    if skipped:
        names = ", ".join(STEP_LABELS.get(step_id, step_id) for step_id in skipped)
        lines.append(f"⏭️ Skipped: {names}.")
    if failed or warned or cancelled or skipped:
        lines.append("")
    lines += ["<details>", "<summary>All phases</summary>", ""]
    lines += ["| Phase | Outcome |", "| --- | --- |"]
    for step_id, step in ordered_steps(steps):
        outcome = step.get("outcome") or "unknown"
        lines.append(
            f"| {STEP_LABELS.get(step_id, step_id)} | {OUTCOME_ICONS.get(outcome, '•')} {outcome} |"
        )
    lines += ["", "</details>", ""]
    return lines


def build_status(steps: dict, job_status: str = "") -> str:
    """The headline status.

    `job.status` wins: `toJSON(steps)` only carries steps with an `id`, so a
    failed prerequisite (dependency install, archive restore) can leave every
    labelled phase skipped while the job itself failed. `outcome` is what
    continue-on-error steps fail — their `conclusion` stays success, so reading
    `conclusion` would hide a failed scraper run.
    """
    if job_status == "cancelled":
        return "⚠️ cancelled"
    if job_status == "failure":
        return "❌ failed"
    failed, warned, cancelled = step_outcomes(steps)
    if failed:
        return "❌ failed"
    if cancelled:
        return "⚠️ cancelled"
    if warned:
        return "⚠️ success with warnings"
    return "✅ success"


def step_outcomes(steps: dict) -> tuple[list[str], list[str], list[str]]:
    """(failed, warned, cancelled) step ids."""
    failed, warned, cancelled = [], [], []
    for step_id, step in steps.items():
        step = step or {}
        if step.get("conclusion") == "failure":
            failed.append(step_id)
        elif "cancelled" in (step.get("conclusion"), step.get("outcome")):
            cancelled.append(step_id)
        elif step.get("outcome") == "failure":
            warned.append(step_id)
    return failed, warned, cancelled


def render(
    slices: dict[str, dict],
    missing: list[str],
    steps: dict,
    scrapers_skipped: bool,
    duration: str | None = None,
    job_status: str = "",
) -> str:
    status = build_status(steps, job_status)
    lines = [f"## Generate Calendar build — {status}", ""]

    if not slices:
        lines += [
            "> ⚠️ The feed health report was not generated this build, so source health is unknown.",
            "",
        ]
        if scrapers_skipped:
            lines += [SCRAPERS_SKIPPED_NOTE, ""]
        lines += phase_section(steps)
        return "\n".join(lines)

    multi_city = len(slices) + len(missing) > 1
    grouped = {city: group_problems(slice_) for city, slice_ in slices.items()}

    attention = sorted(
        [(city, g) for city in slices for g in grouped[city] if g["attention"]],
        key=lambda item: group_sort_key(item[1]),
    )
    ongoing = sorted(
        [(city, g) for city in slices for g in grouped[city] if not g["attention"]],
        key=lambda item: group_sort_key(item[1]),
    )

    # A green headline over a list of new failures is the exact misread this
    # page exists to prevent. Chronic-only problems stay green.
    if attention and status == "✅ success":
        status = "⚠️ success with warnings"
        lines[0] = f"## Generate Calendar build — {status}"

    total_events = total_metric(slices, "total_events")
    delta = fmt_delta(total_metric(slices, "delta"))
    meta = f"**Cities:** {', '.join(slices)} · **Events:** {fmt_int(total_events)} ({delta})"
    if duration:
        meta += f" · **Duration:** {duration}"
    lines += [meta, ""]
    if missing:
        lines += [f"> ⚠️ No health data for: {', '.join(missing)}", ""]

    lines += [
        "| City | Events | Δ | OK | Quiet | Attention |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for city, slice_ in slices.items():
        build = slice_.get("build") or {}
        stats = source_counts(slice_)
        lines.append(
            f"| {city} | {fmt_int(build.get('total_events'))} "
            f"| {fmt_delta(build.get('delta'))} | {stats['ok']} | {stats['quiet']} "
            f"| {sum(1 for g in grouped[city] if g['attention'])} |"
        )
    lines.append("")

    watching = sum(len(s.get("watching") or []) for s in slices.values())
    if watching:
        noun = "source" if watching == 1 else "sources"
        lines += [f"**Watching:** {watching} quiet {noun} (no action).", ""]

    if scrapers_skipped:
        lines += [SCRAPERS_SKIPPED_NOTE, ""]

    if attention:
        lines += [f"### Needs attention ({len(attention)})", ""]
        lines += TABLE_HEAD
        lines += [problem_row(city, g, multi_city) for city, g in attention]
        lines.append("")
    else:
        note = (
            "No new or recent problems this build."
            if ongoing
            else "No sources need attention this build."
        )
        lines += [note, ""]

    if ongoing:
        noun = "problem" if len(ongoing) == 1 else "problems"
        lines += [
            f"### Ongoing ({len(ongoing)})",
            "",
            "<details>",
            f"<summary>Show {len(ongoing)} chronic {noun}</summary>",
            "",
        ]
        lines += TABLE_HEAD
        lines += [problem_row(city, g, multi_city) for city, g in ongoing]
        lines += ["", "</details>", ""]

    lines += phase_section(steps)

    return "\n".join(lines)


def _env_int(name: str):
    try:
        return int(os.environ.get(name, ""))
    except ValueError:
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Render the Generate Calendar run summary")
    parser.add_argument("--report-dir", default=str(DEFAULT_REPORT_DIR))
    parser.add_argument("--summary-file", default=os.environ.get("GITHUB_STEP_SUMMARY"))
    parser.add_argument("--cities", default=os.environ.get("CITIES", ""))
    parser.add_argument("--steps-json", default=os.environ.get("STEPS_JSON", ""))
    parser.add_argument("--job-status", default=os.environ.get("JOB_STATUS", ""))
    parser.add_argument("--started-epoch", type=int, default=_env_int("BUILD_STARTED_EPOCH"))
    parser.add_argument("--now-epoch", type=int, default=None)
    parser.add_argument(
        "--scrapers-skipped",
        action="store_true",
        default=os.environ.get("SCRAPERS_SKIPPED") == "true",
    )
    args = parser.parse_args()

    cities = [c.strip() for c in args.cities.split(",") if c.strip()]
    try:
        steps = json.loads(args.steps_json) if args.steps_json else {}
    except ValueError:
        steps = {}

    text = "> ⚠️ The build summary failed to render; see the step log.\n"
    try:
        slices, missing = load_slices(Path(args.report_dir), cities)

        duration = None
        if args.started_epoch:
            now = args.now_epoch if args.now_epoch is not None else int(time.time())
            duration = fmt_duration(now - args.started_epoch)

        text = render(slices, missing, steps, args.scrapers_skipped, duration, args.job_status)
    except Exception:
        traceback.print_exc()
        text = "> ⚠️ The build summary failed to render; see the step log.\n"
        if isinstance(steps, dict):
            text += "\n" + "\n".join(phase_section(steps))

    try:
        if args.summary_file:
            with Path(args.summary_file).open("a", encoding="utf-8") as handle:
                handle.write(text)
        else:
            print(text)
    except OSError:
        traceback.print_exc()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception:
        traceback.print_exc()
        raise SystemExit(0) from None
