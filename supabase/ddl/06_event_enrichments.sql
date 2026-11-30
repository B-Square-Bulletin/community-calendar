-- Event enrichments table - curator overrides/additions per event
-- Self-standing: enrichments store their own title/start_time/city so they
-- survive even if the original event row is deleted.
--
-- Durable since 20261201130000_durable_enrichments.sql (ADR 0028):
-- source_uid is the durable key (survives event delete/re-create), the
-- event_id FK is ON DELETE SET NULL, and a trigger on events re-attaches a
-- detached enrichment when an event reappears under the same source_uid. The
-- snapshot columns keep a detached row readable; the my-picks feed finds the
-- re-attached row by event_id.

CREATE TABLE IF NOT EXISTS event_enrichments (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  event_id bigint REFERENCES events(id) ON DELETE SET NULL,  -- nullable
  curator_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  rrule text,
  url text,
  description text,
  location text,
  end_time timestamptz,
  categories text[],
  notes text,
  title text,            -- copied from event at creation
  start_time timestamptz, -- copied from event at creation
  city text,             -- copied from event at creation
  curator_name text,     -- display name for source attribution
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),  -- content change time (trigger below)
  source_uid text,       -- durable key; auto-backfilled from events on insert
  UNIQUE(event_id, curator_id)
);

-- The same event may carry one enrichment per curator, so the durable key is
-- the event's source uid together with the curator.
CREATE UNIQUE INDEX IF NOT EXISTS event_enrichments_source_uid_curator_id_key
  ON event_enrichments (source_uid, curator_id);

-- Feed-rendered modification time: the my-picks feed merges this value into
-- LAST-MODIFIED. Advances only when a feed-rendered column changes, so an
-- identical re-upsert leaves it untouched and unchanged feeds stay byte-exact.
-- This set is the enrichment overrides in supabase/functions/my-picks/index.ts;
-- keep the two in sync.
CREATE OR REPLACE FUNCTION public.touch_event_enrichment_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.rrule IS DISTINCT FROM OLD.rrule
     OR NEW.categories IS DISTINCT FROM OLD.categories
     OR NEW.notes IS DISTINCT FROM OLD.notes
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.location IS DISTINCT FROM OLD.location
  THEN
    NEW.updated_at := now();
  ELSE
    -- Also drops any value a client supplies on UPDATE: the database owns
    -- this column. An INSERT is not intercepted, so creation keeps the
    -- default or the value the writer sends.
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS event_enrichments_touch_updated_at ON public.event_enrichments;
CREATE TRIGGER event_enrichments_touch_updated_at
  BEFORE UPDATE ON public.event_enrichments
  FOR EACH ROW EXECUTE FUNCTION public.touch_event_enrichment_updated_at();

-- Copies the durable key from the event on insert and when event_id is
-- re-pointed, so a writer only has to send event_id (as the pick editor does).
-- A capture is owner-only, so a guessed capture id copies nothing; only a
-- service-role write (no auth.uid()) is trusted to copy it. A detached row's
-- key is database-owned, and a direct key edit on a linked row is reset from
-- the event, so the key cannot drift or hide a capture snapshot.
CREATE OR REPLACE FUNCTION fill_event_enrichment_source_uid()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.event_id IS NULL
     AND NEW.source_uid IS DISTINCT FROM OLD.source_uid
     AND auth.uid() IS NOT NULL
  THEN
    RAISE EXCEPTION 'source_uid is database-owned' USING ERRCODE = '42501';
  END IF;

  IF NEW.event_id IS NOT NULL
     AND (
       TG_OP = 'INSERT'
       OR NEW.event_id IS DISTINCT FROM OLD.event_id
       OR NEW.source_uid IS DISTINCT FROM OLD.source_uid
     )
  THEN
    SELECT e.source_uid INTO NEW.source_uid
    FROM events e
    WHERE e.id = NEW.event_id
      AND (
        auth.uid() IS NULL
        OR e.source IS DISTINCT FROM 'poster_capture'
        OR e.source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
      );
    IF NOT FOUND AND TG_OP = 'UPDATE' THEN
      NEW.source_uid := OLD.source_uid;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER event_enrichments_fill_source_uid
  BEFORE INSERT OR UPDATE OF event_id, source_uid ON event_enrichments
  FOR EACH ROW EXECUTE FUNCTION fill_event_enrichment_source_uid();

-- Trigger (on events): re-attaches a detached enrichment's event_id for a
-- re-created event. It must run AFTER because during BEFORE INSERT the events
-- row doesn't exist yet and the FK on event_id would reject it. The depth
-- guard skips the write this trigger itself makes on event_enrichments.
CREATE OR REPLACE FUNCTION reattach_event_enrichment()
RETURNS TRIGGER AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR NEW.source_uid IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE event_enrichments
  SET event_id = NEW.id
  WHERE source_uid = NEW.source_uid
    AND event_id IS DISTINCT FROM NEW.id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_event_enrichment_reattach
  AFTER INSERT OR UPDATE OF source_uid ON events
  FOR EACH ROW EXECUTE FUNCTION reattach_event_enrichment();

-- Index for event lookups
CREATE INDEX IF NOT EXISTS idx_event_enrichments_event_id ON event_enrichments (event_id);

-- Index for curator lookups
CREATE INDEX IF NOT EXISTS idx_event_enrichments_curator_id ON event_enrichments (curator_id);

-- Enable Row Level Security
ALTER TABLE event_enrichments ENABLE ROW LEVEL SECURITY;

-- Enrichments are public, except a capture-derived enrichment: its source_uid
-- keeps the capture owner's key, so only that owner may read it. Rows whose
-- source_uid is NULL or an ordinary event key stay public.
CREATE POLICY "Enrichments are public except owner-only captures"
  ON event_enrichments FOR SELECT
  USING (
    source_uid IS NULL
    OR source_uid NOT LIKE 'poster_capture:%'
    OR (
      auth.uid() IS NOT NULL
      AND source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
    )
  );

-- Users can insert their own enrichments
CREATE POLICY "Users can insert own enrichments"
  ON event_enrichments FOR INSERT
  WITH CHECK (auth.uid() = curator_id);

-- Users can update their own enrichments
CREATE POLICY "Users can update own enrichments"
  ON event_enrichments FOR UPDATE
  USING (auth.uid() = curator_id);

-- Users can delete their own enrichments
CREATE POLICY "Users can delete own enrichments"
  ON event_enrichments FOR DELETE
  USING (auth.uid() = curator_id);
