-- Migration: Point the Off Night Productions feed at the website scraper
--
-- The Ludus storefront source is dead: offnight.ludus.com answers HTTP 403
-- (Cloudflare challenge) to full-browser-header fetches and to a headed
-- Chromium alike (verified 2026-12-10), so ludus.py raised
-- SourceNotReachedError and the source produced nothing. Unlike MCCT
-- (20261212000000), Off Night has no embedded ICS calendar to move to;
-- its Canva site (offnightproductions.org) is the only reachable source,
-- scraped by the new scrapers/offnight.py. Ludus in general sits behind
-- the same challenge, and with MCCT also moved off it, ludus.py has no
-- remaining targets and is deleted in the same change.
--
-- Convert the row in place: same output path (source id unchanged), only
-- scraper_cmd changes. The pending_feeds.txt entry registered alongside
-- points at the same output path, so its insert is skipped as a duplicate
-- on the (city, url) unique key. Idempotent — the LIKE guard makes a
-- re-run a no-op — and a no-op on forks without the row.

DO $$
DECLARE
  out_path text := 'cities/bloomington/off_night_productions.ics';
  new_cmd text := 'python scrapers/offnight.py';
BEGIN
  UPDATE feeds
  SET scraper_cmd = new_cmd
  WHERE city = 'bloomington'
    AND feed_type = 'scraper'
    AND url = out_path
    AND scraper_cmd LIKE '%ludus.py%';
END $$;
