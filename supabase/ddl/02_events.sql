-- Events table - stores calendar events from all sources

CREATE TABLE IF NOT EXISTS events (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  title text NOT NULL,
  start_time timestamptz NOT NULL,
  end_time timestamptz,
  location text,
  description text,
  url text,
  city text,                -- e.g., 'santarosa', 'sebastopol', 'cotati'
  source text,              -- e.g., 'bohemian', 'pressdemocrat' (no date suffix)
  source_id text,           -- filename-derived source identifier for curator reference
  source_uid text UNIQUE,   -- unique ID from source for deduplication
  transcript text,          -- Whisper transcript for audio-captured events
  source_urls jsonb,        -- per-source URLs for aggregator attribution links
  category text,            -- auto-classified bucket (e.g., 'Music & Concerts', 'Arts & Culture')
  ics_categories text[],    -- CATEGORIES values from ICS source
  image_url text,           -- event image URL from ICS ATTACH or scraper
  all_day boolean DEFAULT false,  -- true for all-day events (VALUE=DATE in ICS)
  cluster_id text,             -- legacy compatibility field; removed after the transition build
  duplicate_group text,     -- opaque route group id; NULL = Separate (one row is one group)
  source_names text[],      -- structured, priority-ordered source names from the route
  duplicate_group_representative text, -- route's canonical member source_uid for the group
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()  -- content change time (trigger below)
);

-- Content-sensitive modification time: advances only when a feed-relevant
-- column changes, so an identical re-upsert leaves it untouched.
CREATE OR REPLACE FUNCTION public.touch_event_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.start_time IS DISTINCT FROM OLD.start_time
     OR NEW.end_time IS DISTINCT FROM OLD.end_time
     OR NEW.location IS DISTINCT FROM OLD.location
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.url IS DISTINCT FROM OLD.url
     OR NEW.image_url IS DISTINCT FROM OLD.image_url
     OR NEW.city IS DISTINCT FROM OLD.city
     OR NEW.source IS DISTINCT FROM OLD.source
  THEN
    NEW.updated_at := now();
  ELSE
    -- Also drops any value a client supplies on UPDATE: the database owns
    -- this column. An INSERT keeps the default or an explicit value, which
    -- the backfill relies on.
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS events_touch_updated_at ON public.events;
CREATE TRIGGER events_touch_updated_at
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.touch_event_updated_at();

-- RPC for stale event cleanup (used by load-events edge function;
-- replaces URL-based NOT IN filter that exceeded PostgREST URL length limits)
--
-- Scoped by the ran-source manifest (20261022120000_ran_source_sweep.sql):
-- load-events passes p_sources = the source_ids whose ingestion succeeded this
-- build, so a source that ran and emptied is swept while a failed one keeps
-- its rows. p_sources IS NULL falls back to the old whole-city sweep.
--
-- The per-source 50% check is a signal, not a skip: a source that loses more
-- than half its rows is swept anyway and named in a WARNING, because the
-- manifest says it ran. A truncated scraper run looks the same as real churn
-- at this layer (ADR 0017). The aggregate guard on the legacy whole-city path
-- (20260722210000_guard_delete_stale_events.sql) is unchanged.
--
-- Uses NOT EXISTS (unnest) instead of != ALL() because != ALL() with 3000+ items
-- hits Postgres statement timeout. The unnest pattern is index-friendly and
-- works with the composite events_city_source_uid_idx index.
DROP FUNCTION IF EXISTS delete_stale_events(text, text[]);

CREATE FUNCTION delete_stale_events(
    p_city text, p_source_uids text[], p_sources text[] DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  current_count bigint;
  would_delete bigint;
  incoming_count bigint;
  shrinking_sources text[] := ARRAY[]::text[];
  deleted_count bigint;
BEGIN
  IF p_sources IS NULL THEN
    SELECT count(*) INTO current_count
    FROM events
    WHERE city = p_city;

    SELECT count(*) INTO would_delete
    FROM events e
    WHERE e.city = p_city
      AND e.source_uid IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM unnest(p_source_uids) AS u(uid)
        WHERE u.uid = e.source_uid
      );

    incoming_count := coalesce(array_length(p_source_uids, 1), 0);

    IF current_count > 0
       AND would_delete * 2 > current_count
       AND incoming_count < would_delete THEN
      RAISE EXCEPTION
        'delete_stale_events refused for city %: would delete % of % events '
        'with only % incoming source_uids (>50%% deletion driven by a short '
        'uid list looks like a partial load, not real churn)',
        p_city, would_delete, current_count, incoming_count;
    END IF;
  ELSE
    SELECT coalesce(array_agg(s.source_id), ARRAY[]::text[])
      INTO shrinking_sources
    FROM (
      SELECT e.source_id,
             count(*) AS current_s,
             count(*) FILTER (
               WHERE NOT EXISTS (
                 SELECT 1 FROM unnest(p_source_uids) AS u(uid)
                 WHERE u.uid = e.source_uid
               )
             ) AS stale_s
      FROM events e
      WHERE e.city = p_city
        AND e.source_uid IS NOT NULL
        AND e.source_id = ANY(p_sources)
      GROUP BY e.source_id
    ) s
    WHERE s.stale_s * 2 > s.current_s;

    IF array_length(shrinking_sources, 1) IS NOT NULL THEN
      RAISE WARNING
        'delete_stale_events swept % source(s) for city % after losing more '
        'than half their rows: %',
        array_length(shrinking_sources, 1), p_city,
        array_to_string(shrinking_sources, ', ');
    END IF;
  END IF;

  DELETE FROM events e
  WHERE e.city = p_city
    AND e.source_uid IS NOT NULL
    AND (p_sources IS NULL OR e.source_id = ANY(p_sources))
    AND NOT EXISTS (
      SELECT 1 FROM unnest(p_source_uids) AS u(uid)
      WHERE u.uid = e.source_uid
    );
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

-- Only load-events (service role) may sweep. Without this the default PUBLIC
-- EXECUTE grant let anonymous callers delete events directly through
-- PostgREST, bypassing the edge function (GHSA-qmc5-6cfg-38p7).
REVOKE EXECUTE ON FUNCTION public.delete_stale_events(text, text[], text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_stale_events(text, text[], text[])
  TO service_role;

-- source_uid is UNIQUE, which auto-creates events_source_uid_key. That
-- constraint index is the only unique index on the column: the compound
-- (source, source_uid) index (#339) and the explicit duplicate
-- events_source_uid_unique (#341) were both dropped.

-- Index for city filtering
CREATE INDEX IF NOT EXISTS events_city_idx ON events (city);

-- Index for category filtering
CREATE INDEX IF NOT EXISTS events_category_idx ON events (category);

-- Composite index for delete_stale_events (city + source_uid filter)
CREATE INDEX IF NOT EXISTS events_city_source_uid_idx ON events (city, source_uid);

-- Index for general source-column lookups
CREATE INDEX IF NOT EXISTS events_source_idx ON events (source);

-- Enable Row Level Security (public read for ordinary events)
ALTER TABLE events ENABLE ROW LEVEL SECURITY;

-- Ordinary events are public. A capture row (source = 'poster_capture') is
-- readable only by the user who captured it, because it carries a transcript
-- and the capturing user's identity (ADR 0026).
--
-- Ownership contract: the capture-event edge function writes
--   source_uid = 'poster_capture:<user-id>:<uuid>'
-- The prefix is part of the privacy gate, not an implementation detail. A
-- capture row whose source_uid is NULL or does not carry the caller's prefix
-- is visible only to the service role, so a malformed row fails closed.
CREATE POLICY "Ordinary events are public; captures are owner-only"
  ON events FOR SELECT
  USING (
    source IS DISTINCT FROM 'poster_capture'
    OR (
      auth.uid() IS NOT NULL
      AND source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
    )
  );

-- Only the service role inserts events. The policy previously applied to
-- PUBLIC, so anonymous REST callers could inject rows and bypass the edge
-- function (GHSA-qmc5-6cfg-38p7).
CREATE POLICY "service_role inserts events"
  ON events FOR INSERT
  TO service_role
  WITH CHECK (true);

-- Allow admin users to delete events
CREATE POLICY "Admin users can delete events"
  ON events FOR DELETE
  USING (auth.uid() IN (SELECT user_id FROM admin_users));
