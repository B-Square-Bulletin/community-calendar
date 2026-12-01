-- Owner-only capture rows (ADR 0026)
--
-- A poster or audio capture carries a transcript and the capturing user's
-- identity, so a `source = 'poster_capture'` row is readable only by the user
-- named in its `poster_capture:<user-id>:<uuid>` source uid. Ordinary events
-- stay public, the owner still sees their capture in Picks, the public event
-- view still excludes captures, and the service role (my-picks) still reads
-- every row.
--
-- pgTAP runs as a superuser and bypasses RLS, so each case switches role. anon
-- has no JWT claims; a signed-in user is `request.jwt.claims.sub` plus the
-- authenticated role.
--
-- Run: supabase test db supabase/tests/
-- Or:  make test-sql

BEGIN;
SELECT plan(22);

INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES
  (
    '00000000-0000-0000-0000-0000000000a1',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'owner@example.invalid'
  ),
  (
    '00000000-0000-0000-0000-0000000000a2',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'other@example.invalid'
  );

INSERT INTO events (city, title, start_time, source, source_id, source_uid)
VALUES (
  'test_cap', 'Public show', now() + interval '1 day',
  'Test Feed', 'test_cap_feed', 'cap-public'
);

INSERT INTO events (city, title, start_time, source, source_uid, transcript)
VALUES (
  'test_cap', 'Owner poster', now() + interval '2 day',
  'poster_capture',
  'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111',
  'owner secret transcript'
);

INSERT INTO events (city, title, start_time, source, source_uid, transcript)
VALUES (
  'test_cap', 'Other poster', now() + interval '3 day',
  'poster_capture',
  'poster_capture:00000000-0000-0000-0000-0000000000a2:22222222-2222-2222-2222-222222222222',
  'other secret transcript'
);

INSERT INTO picks (user_id, event_id)
VALUES (
  '00000000-0000-0000-0000-0000000000a1',
  (
    SELECT id FROM events
    WHERE source_uid =
      'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
  )
);

SELECT set_config(
  'test.owner_capture_id',
  (
    SELECT id::text FROM events
    WHERE source_uid =
      'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
  ),
  true
);

-- The view is a materialized snapshot; refresh it so the assertion below
-- observes the rows seeded in this transaction.
REFRESH MATERIALIZED VIEW deduplicated_events;

-- Anon: no capture, no transcript, ordinary events still public.
SET LOCAL ROLE anon;

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    0,
    'anon reads no capture rows'
);

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE transcript = 'owner secret transcript'
    ),
    0,
    'anon reads no capture transcript'
);

SELECT is(
    (SELECT count(*)::int FROM events WHERE source_uid = 'cap-public'),
    1,
    'anon still reads ordinary events'
);

SELECT is(
    (
        SELECT count(*)::int FROM deduplicated_events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    0,
    'the public event view excludes capture rows'
);

RESET ROLE;

-- A second signed-in user: sees neither the owner's capture nor its transcript.
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}',
    true
  );
END
$$;

SET LOCAL ROLE authenticated;

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    0,
    'another user reads no capture rows'
);

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE transcript = 'owner secret transcript'
    ),
    0,
    'another user reads no capture transcript'
);

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a2:22222222-2222-2222-2222-222222222222'
    ),
    1,
    'a user still reads their own capture'
);

SELECT is(
    (SELECT count(*)::int FROM events WHERE source_uid = 'cap-public'),
    1,
    'a signed-in user still reads ordinary events'
);

SELECT throws_ok(
    $$
      INSERT INTO picks (user_id, event_id)
      VALUES (
        '00000000-0000-0000-0000-0000000000a2',
        current_setting('test.owner_capture_id')::bigint
      )
    $$,
    '42501',
    NULL,
    'another user cannot pick a hidden capture'
);

SELECT lives_ok(
    $$
      INSERT INTO event_enrichments (event_id, curator_id, title)
      VALUES (
        current_setting('test.owner_capture_id')::bigint,
        '00000000-0000-0000-0000-0000000000a2',
        'probe'
      )
    $$,
    'another user may create their own enrichment row'
);

SELECT is(
    (
        SELECT source_uid FROM event_enrichments
        WHERE curator_id = '00000000-0000-0000-0000-0000000000a2'
          AND event_id = current_setting('test.owner_capture_id')::bigint
    ),
    NULL,
    'another user''s enrichment does not copy the capture key'
);

RESET ROLE;

-- The owner: capture and transcript visible, other users' captures are not,
-- and the picks-with-event join returns the capture.
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}',
    true
  );
END
$$;

SET LOCAL ROLE authenticated;

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    1,
    'the owner reads their own capture'
);

SELECT is(
    (
        SELECT transcript FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    'owner secret transcript',
    'the owner reads their own transcript'
);

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a2:22222222-2222-2222-2222-222222222222'
    ),
    0,
    'the owner reads no other user''s capture'
);

SELECT is(
    (
        SELECT count(*)::int
        FROM picks p
        JOIN events e ON e.id = p.event_id
        WHERE p.user_id = '00000000-0000-0000-0000-0000000000a1'
          AND e.source_uid =
            'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    1,
    'the owner''s picks-with-event query returns the capture'
);

SELECT lives_ok(
    $$
      INSERT INTO event_enrichments (event_id, curator_id, rrule, title)
      VALUES (
        current_setting('test.owner_capture_id')::bigint,
        '00000000-0000-0000-0000-0000000000a1',
        'FREQ=WEEKLY',
        'owner note'
      )
    $$,
    'the owner may enrich their own capture'
);

SELECT is(
    (
        SELECT source_uid FROM event_enrichments
        WHERE curator_id = '00000000-0000-0000-0000-0000000000a1'
          AND event_id = current_setting('test.owner_capture_id')::bigint
    ),
    'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111',
    'the owner''s enrichment keeps the capture key'
);

SELECT lives_ok(
    $$
      UPDATE event_enrichments SET source_uid = 'wrong'
      WHERE curator_id = '00000000-0000-0000-0000-0000000000a1'
        AND event_id = current_setting('test.owner_capture_id')::bigint
    $$,
    'a direct key edit is accepted by the trigger'
);

SELECT is(
    (
        SELECT source_uid FROM event_enrichments
        WHERE curator_id = '00000000-0000-0000-0000-0000000000a1'
          AND event_id = current_setting('test.owner_capture_id')::bigint
    ),
    'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111',
    'a direct key edit is reset from the event'
);

RESET ROLE;

-- Anon: a capture-derived enrichment is owner-only.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
END
$$;

SET LOCAL ROLE anon;

SELECT is(
    (
        SELECT count(*)::int FROM event_enrichments
        WHERE source_uid =
          'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111'
    ),
    0,
    'anon reads no capture-derived enrichment'
);

RESET ROLE;

-- my-picks reads with the service role.
SET LOCAL ROLE service_role;

SELECT is(
    (
        SELECT count(*)::int FROM events
        WHERE transcript IN ('owner secret transcript', 'other secret transcript')
    ),
    2,
    'service_role reads every capture'
);

RESET ROLE;

-- A detached enrichment's key is database-owned: the owner cannot clear a
-- capture key to make its snapshots public, nor repoint it at another event.
DELETE FROM events
WHERE source_uid =
  'poster_capture:00000000-0000-0000-0000-0000000000a1:11111111-1111-1111-1111-111111111111';

DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}',
    true
  );
END
$$;

SET LOCAL ROLE authenticated;

SELECT throws_ok(
    $$
      UPDATE event_enrichments SET source_uid = 'other-key'
      WHERE curator_id = '00000000-0000-0000-0000-0000000000a1'
        AND event_id IS NULL
    $$,
    '42501',
    NULL,
    'a detached key cannot be rewritten by its owner'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
