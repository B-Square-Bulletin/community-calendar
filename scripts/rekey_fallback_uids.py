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
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scrapers"))

from lib.utils import stable_uid  # noqa: E402

PAGE_SIZE = 1000


@dataclass(frozen=True)
class Change:
    event_id: int
    old_uid: str
    new_uid: str


@dataclass(frozen=True)
class Collision:
    new_uid: str
    left: Change
    right: Change


@dataclass(frozen=True)
class Plan:
    changes: tuple[Change, ...]
    collisions: tuple[Collision, ...]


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
        return dt
    tz = ZoneInfo(tz_name)
    return dt.replace(tzinfo=tz) if dt.tzinfo is None else dt.astimezone(tz)


def _change(
    row: dict[str, Any],
    city_timezones: dict[str, str],
    default_urls: dict[str, str],
) -> Change | None:
    old_uid = (row.get("source_uid") or "").strip()
    if not old_uid:
        return None
    domain = old_uid.rsplit("@", 1)[1] if "@" in old_uid else ""
    new_uid = stable_uid(
        row.get("title") or "",
        _row_start(row, city_timezones),
        row.get("location"),
        row.get("url"),
        domain,
        default_url=default_urls.get(row.get("source") or ""),
    )
    return Change(int(row["id"]), old_uid, new_uid)


def plan_rekey(
    rows: list[dict[str, Any]],
    city_timezones: dict[str, str] | None = None,
    default_urls: dict[str, str] | None = None,
) -> Plan:
    """Map every row to its stable key and name every pair that would collide."""
    timezones = load_city_timezones() if city_timezones is None else city_timezones
    defaults = default_urls or {}
    changes = [change for row in rows if (change := _change(row, timezones, defaults)) is not None]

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
    return Plan(
        tuple(change for change in changes if change.old_uid != change.new_uid),
        tuple(collisions),
    )


def apply_plan(plan: Plan, patch) -> None:
    """Move the event key first so the child triggers copy the new value."""
    if plan.collisions:
        raise RuntimeError("refusing to re-key while two old events share a new key")
    for change in plan.changes:
        patch("events", {"id": f"eq.{change.event_id}"}, {"source_uid": change.new_uid})
        patch(
            "event_enrichments",
            {"source_uid": f"eq.{change.old_uid}"},
            {"source_uid": change.new_uid},
        )
        patch(
            "category_overrides",
            {"source_uid": f"eq.{change.old_uid}"},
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

    plan = plan_rekey(fetch_events(sources, args.city), default_urls=default_urls)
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
        print(f"Re-keyed {len(plan.changes)} event(s).")
        return 0

    print(
        f"Dry run: {len(plan.changes)} event(s) would be re-keyed, "
        f"{len(plan.collisions)} collision(s); nothing written."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
