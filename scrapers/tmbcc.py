#!/usr/bin/env python3
"""
Scraper for the Tibetan Mongolian Buddhist Cultural Center (tmbcc.org),
3655 Snoddy Rd, Bloomington IN.

The site was rebuilt in late 2026 as a hand-authored static site; the
WordPress API (/wp-json) and the RSS feed (/feed/) are gone. Two pages now
carry events:

  /events  "Coming up" cards, each with a day and a short month name (no year)
           plus a blurb, e.g. "3 Dec — Ganden Ngamchoe: 108 butter lamps".
  /news    Announcements whose titles usually carry a retreat's dates
           ("September 8-20"); the card's <time> is the PUBLISH date.

Cards carry no year, so the year is inferred: the title is checked first
(posts say "Losar 2027"), otherwise the publish date (news) or today
(cards) supplies the year, rolling forward when that date is more than
two weeks past. Announcements precede events, so a title date well before
its publish date rolls to the next year. Posts with no confidently
parseable future date are logged and skipped - precision over recall.

A failed fetch of /events, or a page whose cards no longer parse, fails
the run rather than writing an empty or partial calendar.

Date patterns handled:
    "Sept. 8th-20th"                  (day range)
    "May 28th, 29th, & 30th"          (day list -> one spanning event)
    "August 8th, 9th & 10th"
    "April 19 & 20th, 2025"           (explicit year)
    "March 1st"                       (single day)
    "Sept 30 - Oct 2"                 (cross-month range)
    "Saturday, July 26 at 10am"       (with time)

Multi-day retreats become one spanning event. Untimed events default to a
9:00 AM start (5:00 PM end on the last day) - dates are never guessed, but a
daytime default hour is applied.

Usage:
    python scrapers/tmbcc.py --output cities/bloomington/tmbcc.ics
"""

import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])

import argparse
import html as html_mod
import logging
import re
from datetime import date, datetime, timedelta
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from bs4 import BeautifulSoup
from lib.base import BaseScraper

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

EVENTS_URL = "https://tmbcc.org/events"
NEWS_URL = "https://tmbcc.org/news"

DEFAULT_LOCATION = (
    "Tibetan Mongolian Buddhist Cultural Center, 3655 Snoddy Rd, Bloomington, IN 47401"
)

MONTHS = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}

MONTH_PAT = (
    r"(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|"
    r"Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
)
# Month followed by a day number — a bare month word ("may", "march") never
# counts as a date without one.
ANCHOR_RE = re.compile(MONTH_PAT + r"\.?\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?\b", re.IGNORECASE)
# Continuation tokens after the anchor: ", 29th", "& 30th", "- 20th",
# "to Oct 2", "and 10th" ...
TAIL_RE = re.compile(
    r"\s*(?:,|&|and|to|through|thru|[-–—])\s*(?:"
    + MONTH_PAT
    + r"\.?\s+)?(\d{1,2})(?!\d)(?:st|nd|rd|th)?\b",
    re.IGNORECASE,
)
YEAR_AFTER_RE = re.compile(r"^\s*,?\s*(20\d{2})\b")
YEAR_ANY_RE = re.compile(r"\b(20\d{2})\b")
TIME_RE = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b", re.IGNORECASE)


def clean_text(raw: str | None) -> str:
    """Strip HTML tags/entities and normalize whitespace."""
    txt = html_mod.unescape(raw or "")
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = txt.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", txt).strip()


def parse_time(text: str) -> tuple[int, int] | None:
    """Find an explicit am/pm time like '10am' or '10:30 a.m.'."""
    m = TIME_RE.search(text)
    if not m:
        return None
    hour = int(m.group(1))
    minute = int(m.group(2) or 0)
    if not (1 <= hour <= 12) or minute > 59:
        return None
    if m.group(3).lower() == "p" and hour != 12:
        hour += 12
    elif m.group(3).lower() == "a" and hour == 12:
        hour = 0
    return hour, minute


def parse_date_span(text: str) -> dict[str, Any] | None:
    """
    Find the first month-day date phrase in text and consume any
    day-list / range continuation. Returns {'dates': [(month, day), ...],
    'year': int|None, 'time': (h, m)|None} or None.
    """
    m = ANCHOR_RE.search(text)
    if not m:
        return None

    month = MONTHS[m.group(1).lower()]
    day = int(m.group(2))
    if not (1 <= day <= 31):
        return None
    dates = [(month, day)]

    pos = m.end()
    while True:
        t = TAIL_RE.match(text, pos)
        if not t:
            break
        if t.group(1):
            month = MONTHS[t.group(1).lower()]
        d = int(t.group(2))
        if 1 <= d <= 31:
            dates.append((month, d))
        pos = t.end()

    year = None
    y = YEAR_AFTER_RE.match(text[pos:])
    if y:
        year = int(y.group(1))
    else:
        y = YEAR_ANY_RE.search(text)
        if y:
            year = int(y.group(1))

    return {"dates": dates, "year": year, "time": parse_time(text)}


class TmbccScraper(BaseScraper):
    """Scrape event announcements from the TMBCC static site."""

    name = "Tibetan Mongolian Buddhist Cultural Center"
    domain = "tmbcc.org"
    timezone = "America/Indiana/Indianapolis"

    def _fetch(self, url: str) -> str | None:
        req = Request(url, headers=HEADERS)
        try:
            with urlopen(req, timeout=30) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except (HTTPError, URLError, TimeoutError) as e:
            self.logger.warning(f"Failed to fetch {url}: {e}")
            return None

    @staticmethod
    def _card_fields(card: Any, page_url: str) -> dict[str, Any] | None:
        """Title, blurb and absolute link shared by both card kinds."""
        title_el = card.select_one("h3")
        if title_el is None:
            return None
        desc_el = card.select_one("p")
        return {
            "title": clean_text(title_el.get_text()),
            "text": clean_text(desc_el.get_text()) if desc_el else "",
            "link": urljoin(page_url, str(card.get("href") or "")),
        }

    def _parse_events_page(self, html: str) -> list[dict[str, Any]]:
        """Parse the "Coming up" cards into posts with a date_text ("Dec 3")."""
        soup = BeautifulSoup(html, "html.parser")
        posts = []
        for card in soup.select("a.event"):
            date_el = card.select_one(".event__date")
            if date_el is None:
                continue
            day_el = date_el.find("b")
            month_el = date_el.find("span")
            if day_el is None or month_el is None:
                continue
            try:
                day = int(clean_text(day_el.get_text()))
            except ValueError:
                continue
            month_name = clean_text(month_el.get_text())
            if month_name.lower().rstrip(".") not in MONTHS:
                continue
            fields = self._card_fields(card, EVENTS_URL)
            if fields is None:
                continue
            posts.append({"date_text": f"{month_name} {day}", **fields})
        return posts

    def _parse_news_page(self, html: str) -> list[dict[str, Any]]:
        """News cards as posts published on the card's <time> date."""
        soup = BeautifulSoup(html, "html.parser")
        posts = []
        for card in soup.select("a.ncard"):
            time_el = card.select_one("time[datetime]")
            if time_el is None:
                continue
            try:
                published = date.fromisoformat(str(time_el["datetime"]))
            except ValueError:
                continue
            fields = self._card_fields(card, NEWS_URL)
            if fields is None:
                continue
            posts.append({**fields, "published": published})
        return posts

    def _resolve_year(self, month: int, day: int, published: date) -> int:
        """Announcements precede events: publish year, unless that lands
        well before the publish date — then next year."""
        year = published.year
        try:
            candidate = date(year, month, day)
        except ValueError:
            return year
        if candidate < published - timedelta(days=14):
            year += 1
        return year

    def _post_to_event(self, post: dict[str, Any], now: datetime) -> dict[str, Any] | None:
        title = post["title"]
        # Cards carry the day and month in their own markup; news cards carry
        # the date in the title. The body blurb is the fallback.
        span = parse_date_span(post.get("date_text") or title) or parse_date_span(post["text"])
        if not span:
            self.logger.info(f"Skipping (no parseable date): {title!r}")
            return None

        tz = ZoneInfo(self.timezone)
        year = span["year"]
        first_m, first_d = span["dates"][0]
        if year is None:
            # A title may name the year ("Losar 2027"); otherwise the publish
            # date, or today for a card, supplies it.
            named_year = YEAR_ANY_RE.search(title)
            year = (
                int(named_year.group(1))
                if named_year
                else self._resolve_year(first_m, first_d, post.get("published") or now.date())
            )

        # Materialize each (month, day) with year rollover for spans that
        # cross into January (e.g. "Dec 30 - Jan 2").
        try:
            days = []
            y = year
            prev_month = first_m
            for mo, d in span["dates"]:
                if mo < prev_month:
                    y += 1
                prev_month = mo
                days.append(date(y, mo, d))
        except ValueError as e:
            self.logger.info(f"Skipping (invalid date {e}): {title!r}")
            return None

        start_day, end_day = min(days), max(days)
        time = span["time"] or parse_time(f"{title} {post['text']}")
        if time:
            hour, minute = time
        else:
            hour, minute = 9, 0  # daytime default; date itself is parsed, not guessed
        dtstart = datetime(start_day.year, start_day.month, start_day.day, hour, minute, tzinfo=tz)
        if end_day > start_day:
            dtend = datetime(end_day.year, end_day.month, end_day.day, 17, 0, tzinfo=tz)
        else:
            dtend = dtstart + timedelta(hours=2)

        if dtend < now:
            self.logger.debug(f"Skipping past event ({start_day}): {title!r}")
            return None
        # Announcements more than ~18 months out are almost certainly a
        # year-inference error — refuse rather than emit a wrong date.
        if dtstart > now + timedelta(days=550):
            self.logger.info(f"Skipping (implausibly far out, {start_day}): {title!r}")
            return None

        return {
            "title": title,
            "dtstart": dtstart,
            "dtend": dtend,
            "url": post["link"] or EVENTS_URL,
            "location": DEFAULT_LOCATION,
            "description": post["text"][:500],
        }

    def fetch_events(self, now: datetime | None = None) -> list[dict[str, Any]]:
        tz = ZoneInfo(self.timezone)
        now = now or datetime.now(tz)

        posts = []
        events_html = self._fetch(EVENTS_URL)
        if not events_html:
            # The cards are the only listing of the festivals, and /news cannot
            # stand in for them. Return empty and unreached so BaseScraper fails
            # the run instead of writing a partial calendar.
            return []
        cards = self._parse_events_page(events_html)
        if not cards:
            # A 200 page with no cards is broken markup, not a quiet source.
            self.logger.warning(f"No event cards parsed from {EVENTS_URL}")
            return []
        self.mark_source_reached()
        self.logger.info(f"Found {len(cards)} cards on {EVENTS_URL}")
        for card in cards:
            posts.append({**card, "published": now.date()})
        news_html = self._fetch(NEWS_URL)
        if news_html:
            posts.extend(self._parse_news_page(news_html))

        events = []
        seen = set()
        for post in posts:
            event = self._post_to_event(post, now)
            if not event:
                continue
            key = (event["title"].lower(), event["dtstart"].date())
            if key in seen:
                continue
            seen.add(key)
            events.append(event)
        self.logger.info(f"Parsed {len(events)} upcoming events from {len(posts)} posts")
        return events


def main():
    parser = argparse.ArgumentParser(
        description="Scrape Tibetan Mongolian Buddhist Cultural Center events from its site"
    )
    parser.add_argument("--output", "-o", help="Output ICS file")
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    if args.debug:
        logging.getLogger().setLevel(logging.DEBUG)

    scraper = TmbccScraper()
    scraper.run(args.output)


if __name__ == "__main__":
    main()
