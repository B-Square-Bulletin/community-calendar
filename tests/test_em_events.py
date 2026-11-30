#!/usr/bin/env python3
"""Tests for the Events Manager (EM) scraper library."""

import sys
from pathlib import Path

# Add project root to path
sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from contextlib import contextmanager
from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest
import ran_sources as rs
from bs4 import BeautifulSoup, Tag

from scrapers.lib.em_events import EmEventsScraper

TZ = ZoneInfo("America/Indiana/Indianapolis")


class TestParseDate:
    """_parse_date() parses EM date strings into (year, month, day) tuples."""

    def test_parse_date_full_month(self):
        """Parse 'June 18, 2026' — full month name."""
        scraper = EmEventsScraper()
        result = scraper._parse_date("June 18, 2026")
        assert result is not None
        assert result == (2026, 6, 18)

    def test_parse_date_abbreviated(self):
        """Parse 'Jan 5, 2026' — abbreviated month name."""
        scraper = EmEventsScraper()
        result = scraper._parse_date("Jan 5, 2026")
        assert result is not None
        assert result == (2026, 1, 5)


class TestParseTimeRange:
    """_parse_time_range() parses EM time strings into (dtstart, dtend) pairs."""

    def test_parse_standard_range(self):
        """Parse '10:00 am - 10:00 pm' on June 18, 2026."""
        scraper = EmEventsScraper()
        dtstart, dtend = scraper._parse_time_range("10:00 am - 10:00 pm", 2026, 6, 18, TZ)
        assert dtstart == datetime(2026, 6, 18, 10, 0, tzinfo=TZ)
        assert dtend == datetime(2026, 6, 18, 22, 0, tzinfo=TZ)

    def test_parse_pm_to_pm_range(self):
        """Parse '7:00 pm - 10:00 pm' — both PM, no date wrap."""
        scraper = EmEventsScraper()
        dtstart, dtend = scraper._parse_time_range("7:00 pm - 10:00 pm", 2026, 6, 18, TZ)
        assert dtstart == datetime(2026, 6, 18, 19, 0, tzinfo=TZ)
        assert dtend == datetime(2026, 6, 18, 22, 0, tzinfo=TZ)

    def test_parse_single_time(self):
        """Parse '9:00 pm' — single time, no range."""
        scraper = EmEventsScraper()
        dtstart, dtend = scraper._parse_time_range("9:00 pm", 2026, 6, 18, TZ)
        assert dtstart == datetime(2026, 6, 18, 21, 0, tzinfo=TZ)
        assert dtend is None

    def test_parse_all_day(self):
        """Parse 'All Day' — end = start + 1 day."""
        scraper = EmEventsScraper()
        dtstart, dtend = scraper._parse_time_range("All Day", 2026, 6, 18, TZ)
        assert dtstart == datetime(2026, 6, 18, 0, 0, tzinfo=TZ)
        assert dtend == datetime(2026, 6, 19, 0, 0, tzinfo=TZ)


class TestParseLocation:
    """_parse_location() extracts venue name + address from EM HTML."""

    def _wrap(self, inner_html: str) -> Tag:
        """Wrap inner HTML in a container that _parse_location can find."""
        html = f'<div class="em-event">{inner_html}</div>'
        soup = BeautifulSoup(html, "html.parser")
        el = soup.select_one(".em-event")
        assert el is not None
        return el

    def test_parse_location_with_name_and_address(self):
        """Extract venue name and address from a location div."""
        el = self._wrap("""<div class="em-item-meta-line em-event-location">
          <span class="em-icon-location em-icon"></span>
          <div class="em-event-location-info">
            <a href="https://example.org/locations/test-venue/">Test Venue</a>
            <div class="em-event-location-address">123 Main St, Anytown, ST</div>
          </div>
        </div>""")
        scraper = EmEventsScraper()
        result = scraper._parse_location(el)
        assert result == "Test Venue, 123 Main St, Anytown, ST"

    def test_parse_location_name_only(self):
        """Extract venue name when no address is present."""
        el = self._wrap("""<div class="em-item-meta-line em-event-location">
          <div class="em-event-location-info">
            <a href="https://example.org/locations/venue/">Venue Only</a>
          </div>
        </div>""")
        scraper = EmEventsScraper()
        result = scraper._parse_location(el)
        assert result == "Venue Only"


class TestParseEvent:
    """_parse_event() parses a full .em-event HTML fragment into an event dict."""

    def test_parse_complete_event(self):
        """Parse a real EM event HTML fragment with all fields present."""
        html = """<div class="em-event em-item" data-href="https://example.org/events/test-concert/">
          <div class="em-item-info">
            <h3 class="em-item-title">
              <a href="https://example.org/events/test-concert/">Test Concert</a>
            </h3>
            <div class="em-event-meta em-item-meta">
              <div class="em-event-date em-event-meta-datetime">June 18, 2026</div>
              <div class="em-event-time em-event-meta-datetime">7:00 pm - 10:00 pm</div>
              <div class="em-event-location">
                <div class="em-event-location-info">
                  <a href="https://example.org/locations/test-venue/">Test Venue</a>
                  <div class="em-event-location-address">123 Main St, Anytown, ST</div>
                </div>
              </div>
            </div>
          </div>
        </div>"""
        soup = BeautifulSoup(html, "html.parser")
        el = soup.select_one(".em-event")

        scraper = EmEventsScraper()
        scraper.domain = "example.org"
        result = scraper._parse_event(el, TZ)

        assert result is not None
        assert result["title"] == "Test Concert"
        assert result["url"] == "https://example.org/events/test-concert/"
        assert result["dtstart"] == datetime(2026, 6, 18, 19, 0, tzinfo=TZ)
        assert result["dtend"] == datetime(2026, 6, 18, 22, 0, tzinfo=TZ)
        assert result["location"] == "Test Venue, 123 Main St, Anytown, ST"
        assert result["uid"].endswith("@example.org")

    def test_single_time_gets_a_default_end(self):
        """A start time with no end is not emitted as a zero-duration event."""
        html = """<div class="em-event em-item" data-href="https://example.org/events/show/">
          <h3 class="em-item-title"><a href="https://example.org/events/show/">Show</a></h3>
          <div class="em-event-date">June 18, 2026</div>
          <div class="em-event-time">8:00 pm</div>
        </div>"""
        el = BeautifulSoup(html, "html.parser").select_one(".em-event")
        scraper = EmEventsScraper()
        scraper.domain = "example.org"
        result = scraper._parse_event(el, TZ)
        assert result is not None
        assert result["dtstart"] == datetime(2026, 6, 18, 20, 0, tzinfo=TZ)
        assert result["dtend"] == datetime(2026, 6, 18, 22, 0, tzinfo=TZ)

    def test_url_less_event_uid_is_stable_across_runs(self):
        """No URL and no data-event-id must still give a run-stable UID."""
        html = """<div class="em-event em-item">
          <h3 class="em-item-title"><a>Nameless</a></h3>
          <div class="em-event-date">June 18, 2026</div>
          <div class="em-event-time">8:00 pm</div>
        </div>"""
        scraper = EmEventsScraper()
        scraper.domain = "example.org"

        def parse() -> dict:
            el = BeautifulSoup(html, "html.parser").select_one(".em-event")
            result = scraper._parse_event(el, TZ)
            assert result is not None
            return result

        assert parse()["uid"] == parse()["uid"]


class TestOccurrenceExpansion:
    """The AJAX listing is occurrence-expanded; the UID keys each occurrence."""

    @staticmethod
    def _event(url: str, date_text: str, time_text: str, title: str = "Recurring") -> Tag:
        html = f"""<div class="em-event em-item" data-href="{url}">
          <h3 class="em-item-title"><a href="{url}">{title}</a></h3>
          <div class="em-event-date">{date_text}</div>
          <div class="em-event-time">{time_text}</div>
          <div class="em-item-desc"><p>Body text</p></div>
        </div>"""
        soup = BeautifulSoup(html, "html.parser")
        el = soup.select_one(".em-event")
        assert el is not None
        return el

    def test_same_event_on_two_dates_gets_distinct_uids(self):
        """Two occurrences of one recurring event share a URL but not a UID."""
        scraper = EmEventsScraper()
        scraper.domain = "wfhb.org"
        first = scraper._parse_event(
            self._event("https://wfhb.org/events/trivia/", "October 14, 2026", "8:00 pm"), TZ
        )
        second = scraper._parse_event(
            self._event("https://wfhb.org/events/trivia/", "October 21, 2026", "8:00 pm"), TZ
        )
        assert first is not None and second is not None
        assert first["uid"] != second["uid"]

    def test_description_is_read_from_em_item_desc(self):
        """The current EM markup carries the body in .em-item-desc."""
        scraper = EmEventsScraper()
        scraper.domain = "wfhb.org"
        event = scraper._parse_event(
            self._event("https://wfhb.org/events/x/", "October 14, 2026", "8:00 pm"), TZ
        )
        assert event is not None
        assert event["description"] == "Body text"


class TestFetchEventsDedup:
    """fetch_events() keeps distinct occurrences and drops exact repeats."""

    def test_occurrences_kept_and_exact_repeats_dropped(self):
        scraper = EmEventsScraper()
        scraper.domain = "wfhb.org"
        row = {
            "title": "Trivia Night",
            "dtstart": datetime(2026, 10, 14, 20, 0, tzinfo=TZ),
            "dtend": None,
            "url": "https://wfhb.org/events/trivia/",
            "location": "",
            "description": "",
        }
        rows = [
            {**row, "uid": "occurrence-1"},
            {**row, "uid": "occurrence-1"},  # exact repeat of the same occurrence
            {**row, "uid": "occurrence-2"},  # the next week's occurrence
        ]
        with patch.object(scraper, "_fetch_page", return_value=rows):
            events = scraper.fetch_events()
        assert [event["uid"] for event in events] == ["occurrence-1", "occurrence-2"]


class TestFetchPage:
    """_fetch_page() parses real WFHB AJAX HTML into event dicts."""

    FIXTURE_PATH = Path(__file__).parent / "fixtures" / "wfhb_ajax_page1.html"

    def test_fetch_page_returns_events(self):
        """_fetch_page with saved WFHB fixture should return 50 events."""
        scraper = EmEventsScraper()
        scraper.name = "Test WFHB"
        scraper.domain = "wfhb.org"
        scraper.ajax_url = "https://wfhb.org/wp-admin/admin-ajax.php"
        scraper.timezone = "America/Indiana/Indianapolis"
        scraper.default_location = "Bloomington, IN"

        with self.FIXTURE_PATH.open(encoding="utf-8") as f:
            fixture_html = f.read()

        with patch("scrapers.lib.em_events.requests.post") as mock_post:
            mock_post.return_value.text = fixture_html
            mock_post.return_value.status_code = 200
            mock_post.return_value.ok = True

            events = scraper._fetch_page(1)

        # Should parse 50 events from the fixture
        assert len(events) > 40, f"Expected >40 events, got {len(events)}"
        # Verify first event has required fields
        first = events[0]
        assert "title" in first
        assert "url" in first
        assert "dtstart" in first
        assert "dtend" in first
        assert "location" in first
        assert "uid" in first
        assert first["title"], "Title should not be empty"
        assert isinstance(first["dtstart"], datetime)


def _wfhb() -> EmEventsScraper:
    scraper = EmEventsScraper()
    scraper.name = "WFHB Community Calendar"
    scraper.domain = "wfhb.org"
    scraper.ajax_url = "https://wfhb.org/wp-admin/admin-ajax.php"
    scraper.timezone = "America/Indiana/Indianapolis"
    scraper.default_location = "Bloomington, IN"
    return scraper


@contextmanager
def _serve_post(body: str):
    with patch("scrapers.lib.em_events.requests.post") as mock_post:
        mock_post.return_value.text = body
        mock_post.return_value.status_code = 200
        mock_post.return_value.ok = True
        yield mock_post


# The plugin's own empty response: the list wrapper with no .em-event cards.
EMPTY_PAYLOAD = (
    '<div class="em em-view-container" id="em-view-1" data-view="list">\n'
    '\t<div class="em pixelbones em-list em-events-list" id="em-events-list-1" '
    'data-view-id="1">\n'
    '\t<div class="em-pagination em-ajax" data-em-ajax="id=1&amp;limit=50&amp;action=search_events">'
    "</div>\t</div>\n"
    "</div>\n"
)


class TestFetchPageRejectsUnrecognisedPayload:
    """A 200 is not the EM payload; only cards or the empty list marker are."""

    @pytest.mark.parametrize(
        "body", ["0", "<html>blocked</html>", ""], ids=["bare-zero", "block-page", "empty-body"]
    )
    def test_unrecognised_body_raises(self, body):
        with _serve_post(body), pytest.raises(RuntimeError, match="EM payload"):
            _wfhb()._fetch_page(1)

    def test_cards_that_do_not_parse_raise(self):
        """Cards with a changed inner layout parse to nothing: not a quiet source."""
        body = '<div class="em-events-list"><div class="em-event"><p>changed</p></div></div>'
        with _serve_post(body), pytest.raises(RuntimeError, match="none parsed"):
            _wfhb()._fetch_page(1)

    def test_unrecognised_payload_fails_the_run_without_a_calendar(self, tmp_path):
        out = tmp_path / "wfhb.ics"

        with _serve_post("0"), pytest.raises(RuntimeError, match="EM payload"):
            _wfhb().run(str(out))

        assert not out.exists()


class TestRecognisedEmptyPayload:
    """A valid empty EM payload is a quiet source: calendar written and recorded."""

    def test_quiet_calendar_is_written_and_recorded(self, tmp_path):
        out = tmp_path / "wfhb.ics"

        with _serve_post(EMPTY_PAYLOAD):
            _wfhb().run(str(out))

        ics = out.read_text()
        assert "BEGIN:VCALENDAR" in ics
        assert "VEVENT" not in ics
        assert rs.record_ran(out).kind == rs.CALENDAR
        assert (tmp_path / rs.FILENAME).read_text() == "wfhb\n"
