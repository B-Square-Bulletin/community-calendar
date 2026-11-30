-- Durable enrichments (worklist: 07-durable-enrichments)
--
-- Curator enrichments (recurrence, notes, overrides) were destroyed whenever
-- the nightly build's delete_stale_events removed a churned event row: the
-- event_id FK cascaded. This mirrors the durable category override design:
--   1. event_enrichments.source_uid becomes the durable key (backfilled from
--      the event, unique per curator, and copied from the event on insert).
--   2. event_id FK becomes ON DELETE SET NULL so curator work outlives the
--      event row; the snapshot columns keep a detached row readable.
--   3. A trigger on events re-attaches a detached enrichment when an event
--      reappears under the same source_uid, so the my-picks feed (which looks
--      enrichments up by event_id) applies it again.

-- 1. Durable key ------------------------------------------------------

ALTER TABLE event_enrichments ADD COLUMN IF NOT EXISTS source_uid text;

UPDATE event_enrichments ee
SET source_uid = e.source_uid
FROM events e
WHERE ee.event_id = e.id AND ee.source_uid IS NULL;

-- Enrichments are per-curator: one event may carry one enrichment per curator,
-- so the durable key is the source uid together with the curator.
CREATE UNIQUE INDEX IF NOT EXISTS event_enrichments_source_uid_curator_id_key
  ON event_enrichments (source_uid, curator_id);

-- 2. Survive event deletion -------------------------------------------

ALTER TABLE event_enrichments
  DROP CONSTRAINT IF EXISTS event_enrichments_event_id_fkey;

ALTER TABLE event_enrichments
  ADD CONSTRAINT event_enrichments_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL;

-- 3. Populate the durable key on insert (and when event_id is re-pointed), so
--    a writer only has to send event_id, as the pick editor does.

CREATE OR REPLACE FUNCTION fill_event_enrichment_source_uid()
RETURNS TRIGGER AS $$
BEGIN
  -- A detached enrichment's key is database-owned. Otherwise a curator could
  -- clear a capture key (making its snapshots public) or point the row at a
  -- different event. Service-role writes (no auth.uid()) are trusted.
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
    -- Copy the durable key only for an event this caller may see. A capture
    -- row is owner-only, so a guessed capture id must not copy the owner's
    -- UUID into a publicly readable enrichment. Service-role writes are
    -- trusted and keep the key so captures still re-attach.
    SELECT e.source_uid INTO NEW.source_uid
    FROM public.events e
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

DROP TRIGGER IF EXISTS event_enrichments_fill_source_uid ON event_enrichments;
CREATE TRIGGER event_enrichments_fill_source_uid
  BEFORE INSERT OR UPDATE OF event_id, source_uid ON event_enrichments
  FOR EACH ROW EXECUTE FUNCTION fill_event_enrichment_source_uid();

-- 3b. Capture-derived enrichments keep the capture's privacy boundary. An
--     enrichment whose source_uid is a poster_capture key is readable only by
--     that capture's owner; ordinary curator enrichments stay public. A
--     non-owner's attempt to enrich a hidden capture leaves source_uid NULL
--     (the fill trigger above), so it cannot carry the owner's key or become
--     owner-readable.
DROP POLICY IF EXISTS "Enrichments are publicly readable" ON public.event_enrichments;
DROP POLICY IF EXISTS "Enrichments are public except owner-only captures"
  ON public.event_enrichments;
CREATE POLICY "Enrichments are public except owner-only captures"
  ON public.event_enrichments FOR SELECT
  USING (
    source_uid IS NULL
    OR source_uid NOT LIKE 'poster_capture:%'
    OR (
      auth.uid() IS NOT NULL
      AND source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
    )
  );

-- 4. Re-attach a detached enrichment when the event reappears. AFTER, because
--    during BEFORE INSERT the events row does not exist yet and the FK on
--    event_id would reject it. The depth guard skips writes that originated
--    from this trigger's own enrichment update.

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

DROP TRIGGER IF EXISTS on_event_enrichment_reattach ON events;
CREATE TRIGGER on_event_enrichment_reattach
  AFTER INSERT OR UPDATE OF source_uid ON events
  FOR EACH ROW EXECUTE FUNCTION reattach_event_enrichment();
