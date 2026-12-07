# Contributing to Community Calendar

## How to Add Calendar Sources

The Supabase `feeds` table is the source of truth for all ICS feed sources. The tracked `cities/<city>/feeds.txt` is a frozen seed that may lag the database: the nightly build rewrites that file in its own worktree, publishes the live export to the `archive` branch, and never commits it to `main`. Only a maintainer's ad-hoc PR — `scripts/export_feeds_txt.py` run with service credentials — refreshes the seed. Never edit `feeds.txt` by hand; use `pending_feeds.txt`.

### Adding ICS feeds

Add entries to `cities/<city>/pending_feeds.txt`:

```
# Display Name
https://example.com/events/?ical=1

# Another Source
https://www.meetup.com/some-group/events/ical/
```

Each feed is a comment line with the display name, followed by the URL.

**Naming rule:** the `# Display Name` comment is the user-visible source attribution under each event card in the calendar UI. Use the bare canonical venue/source name only — no parenthetical context, no event counts, no strategy notes. Verification details, run-time counts, and discovery notes belong in `cities/<city>/SOURCES_CHECKLIST.md` (or a city-local `STRATEGIES_REVIEW.md`), not here.

The CLI alternative validates the feed and registers it (`--test`
validates only — nothing written):

```bash
python scripts/add_feed.py URL city "Source Name"          # validate + register
python scripts/add_feed.py URL city "Source Name" --test   # validate only
```

After your PR is merged, the next build automatically processes `pending_feeds.txt` — inserting the feeds into the database. It does not remove your entry: duplicates are harmless, so you can delete it in a follow-up PR if you like.

### Adding scrapers

Scraper execution is DB-first: the build runs whatever active scraper
rows exist in the `feeds` table. There is nothing to add to the
workflow — one command registers everything:

```bash
python scripts/add_scraper.py <scraper_name> <city> "<Display Name>"
```

For parameterized base scrapers, pass the scraper's site-specific
arguments and an output filename:

```bash
python scripts/add_scraper.py tribe_rest davis "My Venue" \
  --extra-args '--api-base "https://myvenue.org" --name "My Venue" --timezone America/Los_Angeles' \
  --output-name myvenue
```

The scraper is always tested first — the exact command being
registered, including `--extra-args` — and registration aborts if the
test fails. Add `--test` to validate only, writing nothing. On
success the script appends a scraper entry to
`cities/<city>/pending_feeds.txt`; the next build inserts it into the
`feeds` table (validated at insert time) and the DB-first runner
executes it in that same build. The entry is not removed from the
file; duplicates are harmless, so delete it in a follow-up PR if you
like.

See `scrapers/README.md` for the available base scrapers and how to
form each one's arguments (widget IDs, venue IDs, API bases, etc.).

### Removing sources

Use the Manage Feeds dialog (admin icon) — its Delete button removes
the source's row and all its events in one atomic server operation, for
scrapers and ICS feeds alike.

### Adding, renaming, or removing a city

A city is a directory under `cities/` with a `city.conf` that declares its
timezone. `cities.json` and the `my-picks` function's
`city_timezones.json` are generated from those files, but both are tracked on
`main` — the frontend fetches `cities.json` same-origin and the edge function
ships its map — so the same PR must carry the regenerated copies:

```bash
python scripts/generate_cities_json.py
```

`tests/test_cities_json.py` fails if either tracked copy is stale.

Regenerating the tracked map does not update the running edge function:
redeploy `my-picks` (`supabase functions deploy my-picks --no-verify-jwt`) after
the change, or a newly added city's recurring Picks keep returning 500 until
the next deploy. `--no-verify-jwt` is required for token-only calendar
subscriptions; see `docs/picks.md`.

Adding a city also means adding it to the `ENABLED_CITIES` repository variable
when that variable is set: the nightly build fails, naming the mismatch, if
`ENABLED_CITIES` and the `cities/` directories disagree.

### What NOT to edit

- **`cities/<city>/feeds.txt`** — a frozen seed of the database's
  sources that may lag; a read-only, human-readable reference for what
  the database drives. Builds rewrite it in their own worktree and
  publish the live export to the `archive` branch, never to `main`; only
  a maintainer's ad-hoc `export_feeds_txt.py` PR refreshes the seed. Your
  changes will not survive — use `pending_feeds.txt`.
- **`.github/workflows/generate-calendar.yml`** — carries no per-source
  lines at all: ICS feeds download from the `feeds` table and scrapers
  execute from it too.

### Documenting your research

Update `cities/<city>/SOURCES_CHECKLIST.md` with what you found — working feeds, sources that need scrapers, and non-starters. See `docs/procedures.md` for the template and discovery techniques.

### PR checklist

- [ ] Added ICS feeds to `pending_feeds.txt` (not `feeds.txt`)
- [ ] For scrapers: used `add_scraper.py`
- [ ] Updated `SOURCES_CHECKLIST.md` with findings
- [ ] Tested feed URLs with `add_feed.py --test`
- [ ] For a city added, renamed, or removed: regenerated `cities.json`

## Other Guidelines

- **Pre-commit**: enable once with `pre-commit install` (uses the `pre-commit` framework, not Husky). Python hooks rewrite staged files (`ruff format`, `ruff check --fix`); JS hooks are check-only on staged files (`prettier --check` and `eslint`). Fix with `make format` (`format-js`/`format-python` for one language); full gate with `make lint`.
- **Testing**: JS date-window/helpers seams run under vitest (`tests/js/`, `make test-node` / `pnpm vitest run`, gated in PR CI); browser groups run under Playwright (`make test-browser` / `pnpm playwright test`, gated in PR CI) — `xmlui/test.html` for served-file groups, and `tests/js/date-tabs-a11y.browser.spec.js` for the date-tab accessibility gate (axe + keyboard/focus/360px against the real app). The human screen-reader and live-data checklist lives in `docs/date-tabs-a11y-checklist.md`. Python tests run via `make test` (pytest).
- **Git push**: CI may push between your commits. If `git push` fails, use `git pull --rebase && git push`.
- **Forks**: If you're running your own fork, see `docs/syncing-your-fork.md` for how to set up the feeds table. Forks without a `feeds` table can still use `feeds.txt` directly — `download_feeds.py` falls back to reading it when `SUPABASE_URL` isn't set.
