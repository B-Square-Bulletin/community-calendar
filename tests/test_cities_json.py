#!/usr/bin/env python3
"""cities.json is generated, but it stays on main (#320).

Unlike the other build output, `cities.json` cannot move to the archive
branch: the frontend fetches it same-origin (xmlui/index.html,
xmlui/shell.js) and the my-picks edge function hardcodes the main URL. The
build no longer commits it, so the PR that adds, renames or removes a city
must carry the regenerated copy (ADR 0024). This test is that guard.
"""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GENERATOR = "scripts/generate_cities_json.py"
CITIES_JSON = ROOT / "cities.json"
MY_PICKS_TIMEZONES = ROOT / "supabase/functions/my-picks/city_timezones.json"


def test_cities_json_matches_the_generator():
    artifacts = [
        (CITIES_JSON, "the cities/*/city.conf files"),
        (MY_PICKS_TIMEZONES, "cities.json"),
    ]
    before = {path: path.read_bytes() for path, _ in artifacts}
    try:
        result = subprocess.run(
            [sys.executable, GENERATOR],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, result.stderr
        generated = {path: path.read_bytes() for path, _ in artifacts}
    finally:
        # A drift failure must not leave the worktree dirty.
        for path, bytes_before in before.items():
            path.write_bytes(bytes_before)

    for path, source in artifacts:
        assert generated[path] == before[path], (
            f"{path.relative_to(ROOT)} does not match {source}: "
            f"run `python {GENERATOR}` and commit the result"
        )


def test_my_picks_timezone_map_agrees_with_cities_json():
    """The edge function cannot fetch cities.json, so it ships a copy."""
    cities = json.loads(CITIES_JSON.read_text())
    bundled = json.loads(MY_PICKS_TIMEZONES.read_text())
    expected = {
        city: config["timezone"] for city, config in cities.items() if config.get("timezone")
    }
    assert bundled == expected, (
        "the bundled my-picks timezone map drifted from cities.json: "
        f"run `python {GENERATOR}` and commit the result. "
        f"Missing: {sorted(expected.keys() - bundled.keys())}, "
        f"extra: {sorted(bundled.keys() - expected.keys())}"
    )


def test_every_city_directory_reaches_the_manifest():
    """The generator drops a city whose city.conf has no timezone, silently."""
    directories = {path.name for path in (ROOT / "cities").iterdir() if path.is_dir()}
    manifest = set(json.loads(CITIES_JSON.read_text()))
    assert manifest == directories, (
        "cities.json is missing a city directory: add "
        "`# timezone: <IANA zone>` to cities/<city>/city.conf, then run "
        f"`python {GENERATOR}`. Missing: {sorted(directories - manifest)}"
    )
