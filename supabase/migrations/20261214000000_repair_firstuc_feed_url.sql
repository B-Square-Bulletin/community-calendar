-- Migration: Repair the First United Church feed URL
--
-- firstuc.org dropped The Events Calendar in its redesign: the old Tribe
-- ICS export https://firstuc.org/events/?ical=1 now 404s (HTML error page),
-- /events/ redirects to /news-events/, and wp-json lists no tribe
-- namespace or tribe_events post type (verified 2026-12-11). The church's
-- new /calendar/ page embeds a Google Calendar (src=info@firstuc.org,
-- "First United Church"); its public ICS endpoint serves a valid
-- VCALENDAR (698 VEVENTs, verified 2026-12-11 via add_feed.py --test) and
-- carries the same community-hub groups the Tribe feed did (DSA Group,
-- Al-Anon, AA, NAMI, Peoples Market, Feminist Book Group).
--
-- Repoint the registered Bloomington feed row at the Google Calendar ICS,
-- keeping the display name. The .ics stem changes from firstuc to
-- gcal_info_firstuc_org; feeds.source_ids accumulates the new stem on the
-- next build, as with the MCPL repair. If a replacement row already
-- exists, retire the dead row instead: feeds is unique on (city, url), so
-- two rows cannot share the new URL. Idempotent and a no-op on forks
-- without the row.

DO $$
DECLARE
  dead_url text := 'https://firstuc.org/events/?ical=1';
  new_url text := 'https://calendar.google.com/calendar/ical/info@firstuc.org/public/basic.ics';
BEGIN
  IF EXISTS (SELECT 1 FROM feeds WHERE city = 'bloomington' AND url = new_url) THEN
    -- A replacement row is already present: retire the dead row instead of
    -- colliding with the (city, url) uniqueness constraint.
    UPDATE feeds
    SET status = 'removed'
    WHERE city = 'bloomington'
      AND name = 'First United Church'
      AND url = dead_url;
  ELSE
    UPDATE feeds
    SET url = new_url
    WHERE city = 'bloomington'
      AND name = 'First United Church'
      AND url = dead_url;
  END IF;
END $$;
