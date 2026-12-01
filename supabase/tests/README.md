# Database Tests

This directory contains Supabase-native pgTAP tests for database behavior.

## Canonical Command

```bash
supabase test db supabase/tests/
```

From the repo root, you can also use:

```bash
make test-sql
```

`make test-sql` is a convenience alias for the canonical Supabase command.

## Local Workflow

Prepare the local project database explicitly:

```bash
make setup-local
```

That starts local Supabase and applies migrations with `supabase db reset`.

Then run the database tests:

```bash
make test-sql
```

The test command does not reset the database automatically. If local schema state has drifted, run:

```bash
supabase db reset
```

## Why Local-Only

Database tests in this repo target a disposable local project database. They are not designed to run against production.

## Writing Tests

- Put new pgTAP files in `supabase/tests/`
- Test observable database behavior through public tables, views, and functions
- Prefer transaction-scoped tests (`BEGIN; ... ROLLBACK;`) when possible
- Keep assertions deterministic and isolated from existing local data

## Current Tests

- `test_deduplicated_events.sql` - verifies route persistence columns and the `deduplicated_events` view: one row per stored group, NULL-group isolation, structured source-name aggregation, deterministic representative, and source-URL union
- `test_events_updated_at.sql` - verifies `events.updated_at` moves only when a feed-relevant column changes: every content field advances it, an identical upsert and non-content writes do not, and the read model exposes it
- `test_event_enrichments_updated_at.sql` - verifies `event_enrichments.updated_at` advances on a feed-rendered enrichment edit, stays put on an identical re-upsert, a client-supplied value, or a non-feed write
- `test_admin_only_category_overrides.sql` - verifies only an admin can insert, update, or delete a Category override: non-admin writes are refused and the event's category is unchanged, an admin's write propagates, a delete returns the category to the feed/classifier value on the next write, and pre-existing overrides survive
- `test_durable_enrichments.sql` - verifies an enrichment's durable `source_uid` key: insert copies it from the event, deleting the event detaches the row (`event_id` NULL) with its snapshots and key intact, re-creating the event under the same key re-attaches it, the migration backfill derives the key, it is unique per curator, and the my-picks lookup applies the re-attached row
- `test_owner_only_captures.sql` - verifies a `poster_capture` row and its transcript are readable only by the user named in its `source_uid`: anon and a second signed-in user read nothing, the owner still sees it through Picks, ordinary events stay public, the public view excludes captures, and the service role reads every row
- `test_capture_quota.sql` - verifies the capture usage RPC allows the first 20 extractions in a UTC day, refuses the 21st without incrementing, is service-role only, and uses one atomic `ON CONFLICT` statement
- `test_capture_quota.sql` - verifies the capture usage RPC allows the first 20 extractions in a UTC day, refuses the 21st without incrementing, is service-role only, and uses one atomic `ON CONFLICT` statement
- `test_production_only_objects.sql` - verifies the four production-only objects stay dropped and the remaining unique indexes still serve the load-events `source_uid` upsert and the my-picks token lookup

## Troubleshooting

### Local Supabase is not running

```bash
make setup-local
```

### Tests fail because relations or functions are missing

```bash
supabase db reset
```

### Supabase start fails locally

```bash
supabase stop
docker system prune -f
supabase start
```
