#!/usr/bin/env python3
"""
Scraper for Off Night Productions (offnightproductions.org).

The company sells through Ludus (offnight.ludus.com), whose Cloudflare
challenge now 403s every automated fetch — browser headers and a headed
Chromium alike — so the old Ludus scraper raised SourceNotReachedError
for this source (the scraper was deleted with this change; Ludus has no
remaining targets after MCCT moved to Google Calendar in PR #359).
Unlike MCCT (PR #359), Off Night has no embedded Google/other ICS calendar
on its site; the Canva-exported pages are the only reachable source.

The homepage carries one text block per upcoming production in the page's
embedded JSON. A block's lines are: title, credits, production type, a
date-range line ("FEBRUARY 7–10, 2027", "JUNE 20–23 & 27–30, 2027"), the
venue, then the synopsis. Some blocks are fragments (the production-type
label is the first line, the title lives in a separate block) and are
skipped; month-only announcements ("NOVEMBER 2027") have no performance
days yet and are skipped too.

The site publishes date ranges, never performance times, so each day in a
range becomes one all-day event. Ticket links go to the Ludus storefront,
which humans can open even though scrapers cannot.

Usage:
    python scrapers/offnight.py \\
        --output cities/bloomington/off_night_productions.ics
"""

import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])

import argparse
import json
import logging
import re
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import requests
from lib.base import BaseScraper

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

SITE_URL = "https://offnightproductions.org/"
TICKET_URL = "https://offnight.ludus.com/index.php"
DEFAULT_LOCATION = "Bloomington, IN"

_MONTHS = {
    name: i + 1
    for i, name in enumerate(
        [
            "JANUARY",
            "FEBRUARY",
            "MARCH",
            "APRIL",
            "MAY",
            "JUNE",
            "JULY",
            "AUGUST",
            "SEPTEMBER",
            "OCTOBER",
            "NOVEMBER",
            "DECEMBER",
        ]
    )
}
_MONTH_RE = "|".join(_MONTHS)
# A block's first line is its title unless it is a bare production-type
# label from a fragment block (title in a neighbouring block): either a
# label ending in "PRODUCTION" (any season) or the staged-reading label.
_GENERIC_FIRST_LINES = {"STAGED READING"}
_DATE_LINE_RE = re.compile(rf"^({_MONTH_RE})\s+\d{{1,2}}\b.*\b\d{{4}}\s*$")
_SEGMENT_RE = re.compile(
    rf"^(?:({_MONTH_RE})\s+)?(\d{{1,2}})(?:\s*-\s*(?:({_MONTH_RE})\s+)?(\d{{1,2}}))?$"
)


def expand_date_line(line: str) -> list[date]:
    """Expand "JUNE 20–23 & 27–30, 2027" to one date per performance day.

    Returns [] when the line names no concrete days ("NOVEMBER 2027"), a
    segment does not parse, or the days are calendar-impossible
    ("FEBRUARY 29, 2027"). A cross-year range ("DECEMBER 29–JANUARY 3,
    2027") reads the trailing year as the end's year, so the start falls
    in the previous year; the form with a year before the range
    ("DECEMBER 29, 2026–JANUARY 3, 2027") does not parse.
    """
    text = line.upper().replace("\u2013", "-").replace("\u2014", "-").strip()
    year_match = re.search(r"(\d{4})\s*$", text)
    if not year_match:
        return []
    year = int(year_match.group(1))
    text = text[: year_match.start()].strip().rstrip(",").strip()

    dates: list[date] = []
    month: int | None = None
    for segment in text.split("&"):
        m = _SEGMENT_RE.match(segment.strip().rstrip(",").strip())
        if not m:
            return []
        month_name, day1, end_month_name, day2 = m.groups()
        if month_name:
            month = _MONTHS.get(month_name)
            if month is None:
                return []
        if month is None:
            return []
        end_month = _MONTHS.get(end_month_name) if end_month_name else month
        if end_month is None:
            return []
        # Cross-year range: the trailing year is the end's, so a December
        # start belongs to the previous year.
        start_year = year - 1 if end_month < month else year
        try:
            start = date(start_year, month, int(day1))
            end = start if day2 is None else date(year, end_month, int(day2))
        except ValueError:
            return []
        if end < start:
            return []
        # A following monthless segment inherits this range's end month.
        month = end_month
        dates.extend(start + timedelta(days=i) for i in range((end - start).days + 1))
    return dates


def extract_text_blocks(page_html: str) -> list[list[str]]:
    """Return the Canva page's text blocks: each `"A":[...]` string array
    of prose lines, blank lines removed."""
    decoder = json.JSONDecoder()
    blocks: list[list[str]] = []
    for m in re.finditer(r'"A":\[', page_html):
        try:
            arr, _end = decoder.raw_decode(page_html[m.end() - 1 :])
        except ValueError:
            continue
        if not isinstance(arr, list) or not all(isinstance(x, str) for x in arr):
            continue
        lines = [re.sub(r"\s+", " ", x.replace("\\n", " ").replace("\n", " ")).strip() for x in arr]
        lines = [line for line in lines if line]
        if lines:
            blocks.append(lines)
    return blocks


def _local_today(tz_name: str) -> date:
    """Today in the source's zone. Date-only all-day events stay current
    for their whole local day (see lib/timeutil.past_in_source_zone); a UTC
    date would drop show-day events from 19:00 local onward."""
    return datetime.now(ZoneInfo(tz_name)).date()


def parse_productions(page_html: str, today: date | None = None) -> list[dict[str, Any]]:
    """One all-day event dict per upcoming performance day in the page."""
    if today is None:
        today = _local_today(OffNightScraper.timezone)
    return _events_from_blocks(extract_text_blocks(page_html), today)


def _events_from_blocks(blocks: list[list[str]], today: date) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, tuple[date, ...]]] = set()
    for lines in blocks:
        date_idx = next(
            (i for i, line in enumerate(lines) if _DATE_LINE_RE.match(line.upper())), None
        )
        if date_idx is None or date_idx == 0:
            continue
        title = re.sub(r"\s+", " ", lines[0]).strip()
        upper_title = title.upper()
        if (
            upper_title in _GENERIC_FIRST_LINES
            or upper_title.endswith("PRODUCTION")
            or len(title) > 120
        ):
            continue
        days = [d for d in expand_date_line(lines[date_idx]) if d >= today]
        if not days:
            continue
        key = (title.lower(), tuple(days))
        if key in seen:
            continue
        seen.add(key)

        venue = lines[date_idx + 1] if date_idx + 1 < len(lines) else ""
        location = f"{venue}, Bloomington, IN" if venue and len(venue) <= 60 else DEFAULT_LOCATION
        description = max(lines, key=len)[:500]

        for day in days:
            events.append(
                {
                    "title": title,
                    "dtstart": day,
                    "dtend": day + timedelta(days=1),
                    "url": TICKET_URL,
                    "location": location,
                    "description": description,
                }
            )
    return events


class OffNightScraper(BaseScraper):
    """Scraper for Off Night Productions' Canva site (offnightproductions.org)."""

    name = "Off Night Productions"
    domain = "offnightproductions.org"
    timezone = "America/Indiana/Indianapolis"

    def _fetch_html(self, url: str) -> str | None:
        try:
            resp = requests.get(
                url,
                headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"},
                timeout=30,
            )
            resp.raise_for_status()
            # The Canva export is UTF-8 but declares no charset; requests
            # would decode it as latin-1 and mangle the en-dashes in
            # date ranges ("FEBRUARY 7–10, 2027" -> "7â€“10").
            return resp.content.decode("utf-8")
        except requests.RequestException as exc:
            self.logger.error(f"Failed to fetch {url}: {exc}")
            return None

    def _today(self) -> date:
        return _local_today(self.timezone)

    def fetch_events(self) -> list[dict[str, Any]]:
        self.logger.info(f"Fetching Off Night Productions site: {SITE_URL}")
        page_html = self._fetch_html(SITE_URL)
        if page_html is None:
            return []
        blocks = extract_text_blocks(page_html)
        if not blocks:
            # A 200 without the Canva payload (challenge/maintenance page)
            # is not a reached source: marking it reached would write a
            # false-quiet empty calendar and sweep the source's rows.
            self.logger.error(
                "No Canva text blocks recognized in response; not marking source reached"
            )
            return []
        events = _events_from_blocks(blocks, self._today())
        self.mark_source_reached()
        self.logger.info(f"Extracted {len(events)} upcoming performance day(s)")
        return events


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Scrape Off Night Productions from offnightproductions.org"
    )
    parser.add_argument("--output", "-o", help="Output ICS file path")
    parser.add_argument("--debug", action="store_true", help="Enable debug logging")
    args = parser.parse_args()
    if args.debug:
        logging.getLogger().setLevel(logging.DEBUG)
    OffNightScraper().run(args.output)


if __name__ == "__main__":
    main()
