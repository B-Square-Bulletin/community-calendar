-- Migration: Drop the Gallery at the Vault feed (eventbrite_gallery_vault)
--
-- The registered organizer https://www.eventbrite.com/o/31640015525 is not
-- Bloomington's gallery: its page links galleryvault.org, which is Gallery
-- at the VAULT, 68 Main Street, Springfield, Vermont (verified 2026-12-11).
-- Its events are wrong-city noise for the Bloomington calendar. Bloomington's
-- own Gallery at the Vault (205 N College Ave) has closed down, so there is
-- no local source to repoint at. Drop the source entirely.
--
-- Retire the row as a status='removed' tombstone with source_ids cleared,
-- not a DELETE, so the UNIQUE(city, url) row blocks an accidental re-add of
-- the same output path through the pending-feeds processor (#240 pattern).
-- Delete the events this feed owns, using remove_feed's ownership rule
-- (supabase/ddl/16_feeds.sql): rows whose source_id is in the feed's recorded
-- history, excluding stems another same-city feed also claims, plus
-- exact-name rows no other feed owns (pre-source_ids rows). A merge survivor
-- owned by another feed keeps its row and its saved picks (ADR 0017).
-- Idempotent — the status guard makes a re-run a no-op — and a no-op on
-- forks without the row.

DO $$
DECLARE
  f record;
  has_history boolean;
  shared_ids text[];
BEGIN
  SELECT id, city, name, source_ids INTO f
  FROM feeds
  WHERE city = 'bloomington'
    AND feed_type = 'scraper'
    AND url = 'cities/bloomington/eventbrite_gallery_vault.ics'
    AND name = 'Gallery at the Vault'
    AND status <> 'removed';

  IF NOT FOUND THEN
    RAISE NOTICE 'Gallery at the Vault feed not dropped: row absent or already removed';
    RETURN;
  END IF;

  has_history := cardinality(f.source_ids) > 0;

  shared_ids := ARRAY(
    SELECT unnest(f.source_ids)
    INTERSECT
    SELECT unnest(o.source_ids)
    FROM feeds o
    WHERE o.city = f.city
      AND o.id <> f.id
  );

  DELETE FROM events e
  WHERE e.city = 'bloomington'
    AND (
      (has_history AND e.source_id = ANY(f.source_ids) AND NOT e.source_id = ANY(shared_ids))
      OR (
        e.source = f.name
        AND NOT EXISTS (
          SELECT 1 FROM feeds o
          WHERE o.city = f.city
            AND o.id <> f.id
            AND e.source_id = ANY(o.source_ids)
        )
      )
    );

  UPDATE feeds
  SET status = 'removed', source_ids = '{}'
  WHERE id = f.id;
END $$;
