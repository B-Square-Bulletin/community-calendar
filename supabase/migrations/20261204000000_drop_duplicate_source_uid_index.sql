-- Drop the duplicate unique index on events.source_uid (issue #341).
--
-- events_source_uid_unique was created explicitly in 20260101000000 on top of
-- the UNIQUE constraint on the same column, which already owns
-- events_source_uid_key. Both indexes exist in production and in the
-- migration-built schema, so `supabase db diff` could not flag the waste.
--
-- The constraint index stays and still infers the arbiter for the load-events
-- upsert (ON CONFLICT (source_uid)). No object references the duplicate by
-- name.

DROP INDEX IF EXISTS public.events_source_uid_unique;
