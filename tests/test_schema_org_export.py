#!/usr/bin/env python3
"""Tests for the schema.org export query (#13).

The export must return upcoming events, so the query's lower bound is the UTC
date at call time, not a fixed date from the past. These tests stub the HTTP
call and read the request URL, which is the export's only seam to Supabase.
"""

import json
import sys
import urllib.parse
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from scripts import schema_org_export


class _Response:
    def __init__(self, body: bytes):
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _serve(monkeypatch, events):
    """Stub Supabase with its gte filter applied, returning captured requests."""
    requests = []

    def fake_urlopen(req):
        requests.append(req)
        params = urllib.parse.parse_qs(urllib.parse.urlparse(req.full_url).query)
        lower_bound = params["start_time"][0].removeprefix("gte.")
        body = [e for e in events if e["start_time"][:10] >= lower_bound]
        return _Response(json.dumps(body).encode())

    monkeypatch.setattr(schema_org_export.urllib.request, "urlopen", fake_urlopen)
    return requests


def test_query_lower_bound_is_the_current_utc_date(monkeypatch):
    requests = _serve(monkeypatch, [])

    before = datetime.now(UTC).strftime("%Y-%m-%d")
    schema_org_export.fetch_events("toronto")
    after = datetime.now(UTC).strftime("%Y-%m-%d")

    params = urllib.parse.parse_qs(urllib.parse.urlparse(requests[0].full_url).query)
    assert params["start_time"] in ([f"gte.{before}"], [f"gte.{after}"])


def test_event_before_today_is_excluded_and_today_is_included(monkeypatch):
    events = [
        {"title": "Yesterday", "start_time": "2026-05-09T19:00:00+00:00"},
        {"title": "Today", "start_time": "2026-05-10T19:00:00+00:00"},
        {"title": "Tomorrow", "start_time": "2026-05-11T19:00:00+00:00"},
    ]
    _serve(monkeypatch, events)

    result = schema_org_export.fetch_events("toronto", today="2026-05-10")

    assert [e["title"] for e in result] == ["Today", "Tomorrow"]


def test_category_and_limit_filters_are_unchanged(monkeypatch):
    requests = _serve(monkeypatch, [])

    schema_org_export.fetch_events("toronto", category="Music / Concerts", limit=10)

    params = urllib.parse.parse_qs(urllib.parse.urlparse(requests[0].full_url).query)
    assert params["category"] == ["eq.Music / Concerts"]
    assert params["limit"] == ["10"]
