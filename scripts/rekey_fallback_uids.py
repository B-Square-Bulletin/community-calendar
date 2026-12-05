#!/usr/bin/env python3
"""Re-key events built from a scraper's fallback uid to the stable fallback key.

The old fallback uid hashed the title and the start time, so a reschedule looked
like a new event and took the visitor's Pick with it. The stable key drops the
start time (it is the event's own URL, or the title, local date and location).
This one-time backfill moves a source's existing rows and their durable
Enrichment and Category-override keys onto that new key before the scrape path
switches (ticket 03). Picks are keyed by event id and are left alone.

Usage:
    # Report what would change; writes nothing.
    python scripts/rekey_fallback_uids.py --source "Sycamore Land Trust"

    # Re-key after a clean dry run.
    SUPABASE_URL=... SUPABASE_SERVICE_KEY=... \
        python scripts/rekey_fallback_uids.py --source "Sycamore Land Trust" --apply

Warning: run --apply only when ticket 03 ships before the next Build. A Build
between the two emits the old keys, sweeps the re-keyed rows as stale, and
cascades the Picks on those rows.

A row whose uid does not match the old formula stops the run. Use
--assume-fallback only after checking that the row is a fallback row whose title
was cleaned at the ICS boundary. The local date and the old-formula check use
the city timezone; a Source whose scraper timezone differs needs a manual check.

A Source that sets default_url in code rather than in its scraper command needs
--default-url SOURCE=URL, or the shared URL looks like event identity.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import shlex
import sys
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from html import escape as html_escape
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scrapers"))

from lib.utils import generate_uid, stable_uid  # noqa: E402

PAGE_SIZE = 1000
CHILD_TABLES = ("event_enrichments", "category_overrides")


@dataclass(frozen=True)
class Change:
    event_id: int
    old_uid: str
    new_uid: str
    legacy_uids: tuple[str, ...]

    @property
    def child_keys(self) -> tuple[str, ...]:
        """The keys the child rows may still carry.

        A normal row has one. A partially applied row has already moved the
        event, so try every old-formula candidate. An --assume-fallback row
        keeps its current key plus the candidates.
        """
        if self.old_uid in self.legacy_uids:
            return (self.old_uid,)
        if self.old_uid == self.new_uid:
            return self.legacy_uids
        return tuple(dict.fromkeys((self.old_uid, *self.legacy_uids)))


@dataclass(frozen=True)
class Collision:
    new_uid: str
    left: Change
    right: Change


@dataclass(frozen=True)
class Plan:
    changes: tuple[Change, ...]
    collisions: tuple[Collision, ...]

    @property
    def rekeyed(self) -> int:
        return sum(change.old_uid != change.new_uid for change in self.changes)


def load_city_timezones() -> dict[str, str]:
    try:
        data = json.loads((ROOT / "cities.json").read_text())
    except OSError, json.JSONDecodeError:
        return {}
    return {
        city: config["timezone"]
        for city, config in data.items()
        if isinstance(config, dict) and config.get("timezone")
    }


def _row_start(row: dict[str, Any], city_timezones: dict[str, str]) -> datetime:
    raw = row.get("start_time")
    if not raw:
        raise ValueError(f"event {row.get('id')} has no start_time")
    dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    tz_name = city_timezones.get(row.get("city") or "")
    if not tz_name:
        raise ValueError(
            f"event {row.get('id')} has no known timezone for city {row.get('city')!r}"
        )
    tz = ZoneInfo(tz_name)
    return dt.replace(tzinfo=tz) if dt.tzinfo is None else dt.astimezone(tz)


def _legacy_uids(title: str, start: datetime, domain: str) -> tuple[str, ...]:
    """Every key the old fallback formula can have produced for this row.

    A scraper may have passed an aware source-local time, a naive wall clock,
    UTC, or a date for an all-day event. Its title may also have been stored
    HTML-escaped before the ICS boundary cleaned it.
    """
    titles = tuple(dict.fromkeys((title, html_escape(title, quote=False))))
    starts = (
        start,
        start.replace(tzinfo=None),
        start.astimezone(UTC),
        start.date(),
    )
    return tuple(
        dict.fromkeys(
            generate_uid(candidate_title, start_value, domain)
            for candidate_title in titles
            for start_value in starts
        )
    )


def _change(
    row: dict[str, Any],
    city_timezones: dict[str, str],
    default_urls: dict[str, str],
    assume_fallback: bool = False,
) -> Change | None:
    old_uid = (row.get("source_uid") or "").strip()
    if not old_uid:
        return None
    domain = old_uid.rsplit("@", 1)[1] if "@" in old_uid else ""
    title = row.get("title") or ""
    start = _row_start(row, city_timezones)
    new_uid = stable_uid(
        title,
        start,
        row.get("location"),
        row.get("url"),
        domain,
        default_url=default_urls.get(row.get("source") or ""),
    )
    legacy_uids = _legacy_uids(title, start, domain)
    if old_uid not in legacy_uids and old_uid != new_uid and not assume_fallback:
        raise ValueError(
            f"event {row.get('id')} has source_uid {old_uid!r}, which is not an old "
            f"fallback uid; is {row.get('source')!r} a fallback-uid source? "
            "If the title was cleaned at the ICS boundary, re-run with --assume-fallback."
        )
    return Change(int(row["id"]), old_uid, new_uid, legacy_uids)


def plan_rekey(
    rows: list[dict[str, Any]],
    city_timezones: dict[str, str] | None = None,
    default_urls: dict[str, str] | None = None,
    assume_fallback: bool = False,
) -> Plan:
    """Map every row to its stable key and name every pair that would collide."""
    timezones = load_city_timezones() if city_timezones is None else city_timezones
    defaults = default_urls or {}
    changes = [
        change
        for row in rows
        if (change := _change(row, timezones, defaults, assume_fallback)) is not None
    ]

    by_new_uid: dict[str, list[Change]] = {}
    for change in changes:
        by_new_uid.setdefault(change.new_uid, []).append(change)

    collisions = [
        Collision(new_uid, left, right)
        for new_uid, group in by_new_uid.items()
        for left, right in itertools.combinations(
            sorted(group, key=lambda change: change.event_id), 2
        )
    ]
    return Plan(tuple(changes), tuple(collisions))


def apply_plan(plan: Plan, patch) -> None:
    """Move the event key first so the child triggers copy the new value.

    Already-moved rows stay in the plan so a re-run after a partial apply can
    repair the child keys that were left behind. A re-run checks up to four
    candidates per already-moved row; the extra no-op PATCHes are the cost of
    that repair.
    """
    if plan.collisions:
        raise RuntimeError("refusing to re-key while two old events share a new key")
    for change in plan.changes:
        if change.old_uid != change.new_uid:
            patch("events", {"id": f"eq.{change.event_id}"}, {"source_uid": change.new_uid})
        for legacy_uid in change.child_keys:
            for resource in CHILD_TABLES:
                patch(
                    resource,
                    {"source_uid": f"eq.{legacy_uid}"},
                    {"source_uid": change.new_uid},
                )


def _request(method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_KEY"]
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(
        f"{base}/rest/v1/{path}",
        data=data,
        method=method,
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        },
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def fetch_default_urls(sources: list[str], city: str | None = None) -> dict[str, str]:
    """The Source's fallback URL, taken from its registered scraper command.

    The builder stores that URL in events.url when an event has no URL of its
    own, so the backfill must look through it rather than treat it as identity.
    """
    params = {
        "select": "name,scraper_cmd",
        "feed_type": "eq.scraper",
        "status": "in.(active,pending)",
        "name": f"in.({','.join(json.dumps(source) for source in sources)})",
    }
    if city:
        params["city"] = f"eq.{city}"
    rows = json.loads(_request("GET", f"feeds?{urllib.parse.urlencode(params)}"))

    defaults: dict[str, str] = {}
    for row in rows:
        if row.get("name") not in sources or not row.get("scraper_cmd"):
            continue
        try:
            tokens = shlex.split(row["scraper_cmd"])
        except ValueError:
            continue
        if "--default-url" in tokens:
            index = tokens.index("--default-url")
            if index + 1 < len(tokens):
                defaults[row["name"]] = tokens[index + 1]
    return defaults


def fetch_events(sources: list[str], city: str | None = None) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    offset = 0
    while True:
        params = {
            "select": "id,source,source_uid,title,start_time,location,url,city",
            "source": f"in.({','.join(json.dumps(source) for source in sources)})",
            "order": "id.asc",
            "limit": str(PAGE_SIZE),
            "offset": str(offset),
        }
        if city:
            params["city"] = f"eq.{city}"
        page = json.loads(_request("GET", f"events?{urllib.parse.urlencode(params)}"))
        rows.extend(page)
        if len(page) < PAGE_SIZE:
            return rows
        offset += PAGE_SIZE


def _patch(resource: str, filters: dict[str, str], payload: dict[str, Any]) -> None:
    _request("PATCH", f"{resource}?{urllib.parse.urlencode(filters)}", payload)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        action="append",
        required=True,
        help="Scraper source name whose events use the old fallback uid; repeatable",
    )
    parser.add_argument("--city", help="Limit to one city")
    parser.add_argument(
        "--default-url",
        action="append",
        default=[],
        metavar="SOURCE=URL",
        help="Override the Source's fallback URL (repeatable); a row URL equal to it is not identity",
    )
    parser.add_argument(
        "--assume-fallback",
        action="store_true",
        help=(
            "Re-key rows whose uid does not match the old formula. Use only after "
            "checking that the row is a fallback row with a cleaned title or a "
            "source timezone different from the city's."
        ),
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Report only (default)")
    mode.add_argument("--apply", action="store_true", help="Write the new keys")
    args = parser.parse_args(argv)

    sources = [name.strip() for value in args.source for name in value.split(",") if name.strip()]
    if not sources:
        parser.error("--source must name at least one source")

    if not os.environ.get("SUPABASE_URL") or not os.environ.get("SUPABASE_SERVICE_KEY"):
        print("Set SUPABASE_URL and SUPABASE_SERVICE_KEY", file=sys.stderr)
        return 1

    default_urls = fetch_default_urls(sources, args.city)
    for override in args.default_url:
        source, _, url = override.partition("=")
        if not source or not url:
            parser.error("--default-url must be SOURCE=URL")
        default_urls[source.strip()] = url.strip()

    try:
        plan = plan_rekey(
            fetch_events(sources, args.city),
            default_urls=default_urls,
            assume_fallback=args.assume_fallback,
        )
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    for collision in plan.collisions:
        print(
            f"COLLISION {collision.new_uid}: "
            f"{collision.left.old_uid} (event {collision.left.event_id}) and "
            f"{collision.right.old_uid} (event {collision.right.event_id})"
        )

    if args.apply:
        if plan.collisions:
            print(
                f"Refusing to apply: {len(plan.collisions)} collision(s); "
                "resolve them and re-run the dry run.",
                file=sys.stderr,
            )
            return 1
        apply_plan(plan, _patch)
        print(f"Re-keyed {plan.rekeyed} event(s).")
        return 0

    print(
        f"Dry run: {plan.rekeyed} event(s) would be re-keyed, "
        f"{len(plan.collisions)} collision(s); nothing written."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
