"""A city whose sources all ran may legitimately produce no events (#233).

A one-feed city that empties after its season ends must reach the loader so the
scoped stale sweep can clear its rows. The ran-source manifest is the loader's
authority; when it is absent or empty, an empty payload stays an error.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from validate_pipeline import validate_city

from tests.helpers import make_ics, make_vevent

# Headers-only calendar, over the size floor but with no BEGIN:VEVENT.
EMPTY_ICS = make_ics(
    "",
    tz_header="X-WR-TIMEZONE:America/Indiana/Indianapolis\r\nX-PADDING:" + "x" * 40,
)
POPULATED_ICS = make_ics(
    make_vevent(
        "Show",
        "DTSTART:20261205T190000Z",
        "DTEND:20261205T200000Z",
        "uid-1",
    ),
    tz_header="X-WR-TIMEZONE:America/Indiana/Indianapolis\r\nX-PADDING:" + "x" * 40,
)


def _city(root: Path, ics: str, events_json: str, ran_sources: str | None) -> Path:
    city_dir = root / "bloomington"
    city_dir.mkdir(parents=True)
    (city_dir / "combined.ics").write_text(ics)
    (city_dir / "events.json").write_text(events_json)
    if ran_sources is not None:
        (city_dir / "ran_sources.txt").write_text(ran_sources)
    return root


def _levels(findings) -> list[str]:
    return [finding.level for finding in findings]


def test_empty_calendar_with_a_ran_manifest_warns_instead_of_failing(tmp_path):
    findings = validate_city("bloomington", _city(tmp_path, EMPTY_ICS, "[]", "feed-a\n"))

    assert "error" not in _levels(findings), [str(f) for f in findings]
    assert "warning" in _levels(findings), [str(f) for f in findings]


def test_empty_calendar_without_a_manifest_is_still_an_error(tmp_path):
    findings = validate_city("bloomington", _city(tmp_path, EMPTY_ICS, "[]", None))

    assert "error" in _levels(findings), [str(f) for f in findings]


def test_empty_calendar_with_an_empty_manifest_is_still_an_error(tmp_path):
    findings = validate_city("bloomington", _city(tmp_path, EMPTY_ICS, "[]", ""))

    assert "error" in _levels(findings), [str(f) for f in findings]


def test_empty_json_over_a_populated_calendar_is_an_error(tmp_path):
    findings = validate_city("bloomington", _city(tmp_path, POPULATED_ICS, "[]", "feed-a\n"))

    assert "error" in _levels(findings), [str(f) for f in findings]


def test_events_json_that_is_not_an_array_is_an_error(tmp_path):
    findings = validate_city("bloomington", _city(tmp_path, EMPTY_ICS, "{}", "feed-a\n"))

    assert "error" in _levels(findings), [str(f) for f in findings]
