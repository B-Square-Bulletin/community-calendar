-- Migration: Convert the Boys & Girls Clubs of Bloomington feed to a Tribe REST scraper
--
-- bgcbloomington.org moved its calendar from /events/list/ to /events/. The old
-- ICS export URL now drops the connection, and the new one answers HTTP 200
-- with an empty body (Content-Length: 0, text/html) instead of a VCALENDAR, so
-- the source has produced no calendar for every build since at least 2026-10-17.
-- The site's own "Subscribe" link still advertises that dead ?ical=1 URL.
--
-- The Tribe REST API on the same site is healthy:
--   https://bgcbloomington.org/wp-json/tribe/events/v1/events/
-- It returns full event records (title, start/end, venue, description, url,
-- stable event id) and paginates. Convert the row from an ics_url feed to a
-- tribe_rest.py scraper, matching the earlier Tribe conversions.
--
-- A previous attempt fixed this by hand-editing cities/bloomington/feeds.txt
-- without a migration; the next build regenerated feeds.txt from this row and
-- silently undid it. The DB is the source of truth, so the fix belongs here.
--
-- Idempotent and a no-op on forks without the row.

DO $$
DECLARE
  out_path text := 'cities/bloomington/bgcbloomington.ics';
  cmd text := 'python scrapers/tribe_rest.py --api-base "https://bgcbloomington.org" --name "Boys & Girls Club Bloomington" --timezone America/Indiana/Indianapolis --output cities/bloomington/bgcbloomington.ics';
BEGIN
  UPDATE feeds
  SET feed_type = 'scraper',
      url = out_path,
      scraper_cmd = cmd
  WHERE city = 'bloomington'
    AND feed_type = 'ics_url'
    AND url LIKE 'https://bgcbloomington.org/%';
END $$;
