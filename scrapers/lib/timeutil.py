"""Timezone-safe datetime helpers shared by scrapers and pipeline scripts.

The DTZ ruff rules require every datetime construction/parse to be
timezone-aware. But the calendar's domain model (see CONTEXT.md) keeps
wall-clock times naive until the ICS→JSON boundary: scrapers parse "the clock
time on the venue's wall", with no zone attached at scrape time. These helpers
centralize that intentional naivety so a single documented `# noqa` per helper
explains the rationale instead of ~120 inline suppressions.

Three categories:
- Wall-clock helpers (`wall_clock`, `parse_naive_ics`) — deliberately naive.
- UTC helpers (`utc_now`, `utc_today`) — timezone-aware, used wherever the
  pipeline needs "right now".
- Source-zone helpers (`in_source_zone`, `past_in_source_zone`) — read a naive
  source timestamp as the Source's declared zone.
"""

import re
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

# City timezone fallback, matching scripts/ics_to_json.py (CONTEXT.md).
DEFAULT_TIMEZONE = "America/Los_Angeles"

_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}")


def wall_clock(year, month, day, hour=0, minute=0, second=0, microsecond=0):
    """Construct a naive wall-clock datetime in the venue's local zone.

    Deliberately naive: the source site states a clock time, not a zone, so a
    zone cannot be attached at scrape time. ics_to_json.py stamps TZID/city
    timezone at the ICS→JSON boundary.
    """
    return datetime(year, month, day, hour, minute, second, microsecond)  # noqa: DTZ001


def parse_naive_ics(dt_str, fmt):
    """Parse a wall-clock datetime string with a strptime format.

    Deliberately naive: same rationale as wall_clock(). The pipeline attaches
    a zone later; parsing with %z here would wrongly force a zone on text the
    source never zoned.
    """
    return datetime.strptime(dt_str, fmt)  # noqa: DTZ007


def utc_now():
    """Return the current absolute instant in UTC."""
    return datetime.now(UTC)


def utc_today():
    """Return today's date in UTC, matching the pipeline's ±1-day tolerance."""
    return utc_now().date()


def assume_utc(dt):
    """Return an aware datetime, stamping UTC on a naive value and passing
    an already-aware value through unchanged.

    Only for sources that genuinely state UTC. A zoneless source timestamp is
    a wall clock, not UTC: use `in_source_zone` instead.
    """
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def source_zone(tz_name=None):
    """The zone a naive source timestamp means: the Source's declared zone,
    falling back to the city timezone."""
    return ZoneInfo(tz_name or DEFAULT_TIMEZONE)


def in_source_zone(dt, tz_name=None):
    """Read a source timestamp as an absolute instant.

    A naive value is the Source's wall clock in `tz_name`. An explicit offset
    or `Z` is already an instant, so it passes through unchanged.
    """
    if dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=source_zone(tz_name))


def is_date_only(value):
    """True for a bare ISO date (`2026-11-29`), which means an all-day event."""
    return bool(_DATE_ONLY.fullmatch((value or "").strip()))


def past_in_source_zone(value, dtstart, tz_name=None):
    """True when a source timestamp is before now, read as the source's clock.

    A date-only value is all-day: it stays current for its whole local day, so
    an event scraped this morning is not dropped this evening.
    """
    now = utc_now()
    if is_date_only(value):
        return dtstart.date() < now.astimezone(source_zone(tz_name)).date()
    return dtstart < now
