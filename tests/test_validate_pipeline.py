"""A city whose sources all ran may legitimately produce no events (#233).

A one-feed city that empties after its season ends must reach the loader so the
scoped stale sweep can clear its rows. The ran-source manifest is the loader's
authority; when it is absent or empty, an empty payload stays an error.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from validate_pipeline import validate_city

# Headers-only calendar: over the size floor, but no BEGIN:VEVENT.
EMPTY_ICS = "\r\n".join(
    [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Community Calendar//Test//EN",
        "X-PADDING:" + "x" * 120,
        "END:VCALENDAR",
        "",
    ]
)


def _empty_city(root: Path, ran_sources: str | None) -> Path:
    city_dir = root / "bloomington"
    city_dir.mkdir(parents=True)
    (city_dir / "combined.ics").write_text(EMPTY_ICS)
    (city_dir / "events.json").write_text("[]")
    if ran_sources is not None:
        (city_dir / "ran_sources.txt").write_text(ran_sources)
    return root


def _levels(findings) -> list[str]:
    return [finding.level for finding in findings]


def test_empty_calendar_with_a_ran_manifest_warns_instead_of_failing(tmp_path):
    findings = validate_city("bloomington", _empty_city(tmp_path, "feed-a\n"))

    assert "error" not in _levels(findings), [str(f) for f in findings]
    assert "warning" in _levels(findings), [str(f) for f in findings]


def test_empty_calendar_without_a_manifest_is_still_an_error(tmp_path):
    findings = validate_city("bloomington", _empty_city(tmp_path, None))

    assert "error" in _levels(findings), [str(f) for f in findings]


def test_empty_calendar_with_an_empty_manifest_is_still_an_error(tmp_path):
    findings = validate_city("bloomington", _empty_city(tmp_path, ""))

    assert "error" in _levels(findings), [str(f) for f in findings]
