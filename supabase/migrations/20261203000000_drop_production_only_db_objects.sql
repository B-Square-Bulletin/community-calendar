-- Drop objects that existed only in production (issue #339). No migration
-- created them, so `supabase db diff --linked` reported all four.
--
-- get_source_counts(text): no caller in the UI, edge functions, or scripts.
--   The sources dialog it was written for is gone, so its anon/authenticated
--   EXECUTE grant only widened the read surface.
-- refresh_source_names_v2(text): writes to public.source_names, dropped in
--   20261024140000, so it cannot succeed. It also ran SECURITY DEFINER with
--   statement_timeout = 0.
-- events_source_source_uid_key: plain unique index on (source, source_uid),
--   redundant with the unique source_uid index. The DROP CONSTRAINT in
--   20260422200000 was a no-op because this object is an index, not a
--   constraint.
-- feed_tokens_token_idx: duplicate btree of the UNIQUE constraint index
--   feed_tokens_token_key, which still serves the my-picks equality lookup.

DROP FUNCTION IF EXISTS public.get_source_counts(text);
DROP FUNCTION IF EXISTS public.refresh_source_names_v2(text);
DROP INDEX IF EXISTS public.events_source_source_uid_key;
DROP INDEX IF EXISTS public.feed_tokens_token_idx;
