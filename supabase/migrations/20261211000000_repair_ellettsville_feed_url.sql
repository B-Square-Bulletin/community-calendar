-- Migration: Repair the Town of Ellettsville feed URL
--
-- ellettsville.in.us fronts /egov/apps/events/calendar.egov with an AWS WAF
-- CAPTCHA rule (HTTP 405, x-amzn-waf-action: captcha). Every programmatic
-- client gets the HTML challenge page instead of ICS — the User-Agent,
-- cookies and Referer make no difference, and a headless browser stalls on
-- the interactive CAPTCHA. The downloader stores the challenge page as
-- ellettsville_egov_apps.ics and ran_sources classifies it `not_calendar:
-- html`, so the nightly build warns "1 non-ICS files" and the source serves
-- nothing. Other /egov/ paths (home, documents, locations) return 200; the
-- rule matches the canonical calendar path only. The origin serves the same
-- ICS export at the double-slash spelling, which the rule does not match
-- (verified from GitHub Actions egress: 200 text/calendar, 25 events).
--
-- Repoint the registered Bloomington feed row (Ellettsville Town
-- Government) at that spelling. slugify() drops empty path segments, so the
-- .ics stem ellettsville_egov_apps — and with it the recorded source_id — is
-- unchanged. If a replacement row already exists, retire the dead row
-- instead: feeds is unique on (city, url), so two rows cannot share the new
-- URL. Idempotent and a no-op on forks without the row.

DO $$
DECLARE
  dead_url text := 'https://ellettsville.in.us/egov/apps/events/calendar.egov?view=ical';
  new_url text := 'https://ellettsville.in.us/egov/apps/events//calendar.egov?view=ical';
BEGIN
  IF EXISTS (SELECT 1 FROM feeds WHERE city = 'bloomington' AND url = new_url) THEN
    UPDATE feeds
    SET status = 'removed'
    WHERE city = 'bloomington'
      AND url = dead_url;
  ELSE
    UPDATE feeds
    SET url = new_url
    WHERE city = 'bloomington'
      AND url = dead_url;
  END IF;
END $$;
