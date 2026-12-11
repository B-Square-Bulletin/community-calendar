-- Migration: Convert the Monroe County Civic Theater feed to its Google Calendar ICS
--
-- MCCT moved its community calendar to https://www.mcct.org/community-calendar/,
-- which embeds a Google Calendar (src=info@mcct.org, "Regional Theater
-- Calendar"). The old Ludus storefront source is dead: mcct.ludus.com/index.php
-- answers HTTP 403 to the full-browser-header Ludus fetch (verified
-- 2026-12-10), so ludus.py raises SourceNotReachedError and the source
-- produces nothing. The embedded calendar's public ICS endpoint serves a
-- valid VCALENDAR (493 VEVENTs, verified 2026-12-10 via add_feed.py --test).
--
-- Convert the row in place from a ludus.py scraper to an ics_url feed,
-- keeping the same row and display name — the inverse of the Tribe
-- conversions (20261207000000_convert_bgcbloomington_feed_to_scraper.sql).
-- If a replacement row already exists, retire the dead row instead: feeds
-- is unique on (city, url), so two rows cannot share the new URL.
-- Idempotent and a no-op on forks without the row.

DO $$
DECLARE
  out_path text := 'cities/bloomington/mcct.ics';
  new_url text := 'https://calendar.google.com/calendar/ical/info@mcct.org/public/basic.ics';
BEGIN
  IF EXISTS (SELECT 1 FROM feeds WHERE city = 'bloomington' AND url = new_url) THEN
    UPDATE feeds
    SET status = 'removed', source_ids = '{}'
    WHERE city = 'bloomington'
      AND feed_type = 'scraper'
      AND url = out_path;
  ELSE
    UPDATE feeds
    SET feed_type = 'ics_url',
        url = new_url,
        scraper_cmd = NULL
    WHERE city = 'bloomington'
      AND feed_type = 'scraper'
      AND url = out_path;
  END IF;
END $$;
