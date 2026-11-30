-- Admin-only category override writes (pgTAP)
--
-- A Category override relabels an event for every visitor, so the database
-- requires an admin for INSERT, UPDATE and DELETE (ADR 0025). The pencil icon
-- in the UI is a convenience, not the gate. SELECT stays public: the
-- classifier reads this table as few-shot examples.
--
-- The write attempts need a role switch: pgTAP runs as a superuser, which
-- bypasses RLS, so the GRANTs would still allow the write. RLS is what denies.
--
-- Run: supabase test db supabase/tests/
-- Or:  make test-sql

BEGIN;
SELECT plan(16);

-- Two signed-in users: an admin and an ordinary curator.
INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-ac-admin@example.invalid'),
  ('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pgtap-ac-curator@example.invalid');

INSERT INTO admin_users (user_id)
VALUES ('00000000-0000-0000-0000-0000000001a1');

INSERT INTO events (city, title, start_time, source, source_uid, category)
VALUES
  ('test_ac', 'Override written before the change', now(), 'Test Source', 'ac-existing', 'Community'),
  ('test_ac', 'Event the admin relabels', now(), 'Test Source', 'ac-admin', 'Community');

-- The override this table already holds before the admin-only rule lands:
-- inserted as the superuser, which bypasses RLS.
INSERT INTO category_overrides (event_id, category, curator_id)
VALUES (
  (SELECT id FROM events WHERE source_uid = 'ac-existing'),
  'Arts & Culture',
  '00000000-0000-0000-0000-0000000001a2'
);

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-existing'),
    'Arts & Culture',
    'a pre-existing override still relabels its event'
);

-- Reading overrides is public (the classifier's few-shot query).
SET LOCAL ROLE anon;

SELECT is(
    (SELECT count(*)::int FROM category_overrides WHERE source_uid = 'ac-existing'),
    1,
    'anon can read an override'
);

SELECT throws_ok(
    $$ INSERT INTO category_overrides (event_id, category, curator_id)
       VALUES ((SELECT id FROM events WHERE source_uid = 'ac-admin'),
               'Spam', '00000000-0000-0000-0000-0000000001a2') $$,
    '42501',
    NULL,
    'anon cannot create an override'
);

RESET ROLE;

-- A signed-in non-admin, writing as themselves.
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000001a2","role":"authenticated"}',
    true
  );
END
$$;

SET LOCAL ROLE authenticated;

SELECT throws_ok(
    $$ INSERT INTO category_overrides (event_id, category, curator_id)
       VALUES ((SELECT id FROM events WHERE source_uid = 'ac-admin'),
               'Spam', '00000000-0000-0000-0000-0000000001a2') $$,
    '42501',
    NULL,
    'a signed-in non-admin cannot create an override'
);

-- RLS filters a non-admin's UPDATE and DELETE to zero rows.
UPDATE category_overrides SET category = 'Spam' WHERE source_uid = 'ac-existing';

DELETE FROM category_overrides WHERE source_uid = 'ac-existing';

RESET ROLE;

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-admin'),
    'Community',
    'the rejected insert leaves its event category unchanged'
);

SELECT is(
    (SELECT category FROM category_overrides WHERE source_uid = 'ac-existing'),
    'Arts & Culture',
    'a non-admin update changes no override'
);

SELECT is(
    (SELECT count(*)::int FROM category_overrides WHERE source_uid = 'ac-existing'),
    1,
    'a non-admin delete removes no override'
);

-- The same operations as the admin.
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000001a1","role":"authenticated"}',
    true
  );
END
$$;

SET LOCAL ROLE authenticated;

SELECT lives_ok(
    $$ INSERT INTO category_overrides (event_id, category, curator_id)
       VALUES ((SELECT id FROM events WHERE source_uid = 'ac-admin'),
               'Theater', '00000000-0000-0000-0000-0000000001a1') $$,
    'an admin can create an override'
);

SELECT is(
    (SELECT category FROM category_overrides WHERE source_uid = 'ac-admin'),
    'Theater',
    'the admin override row is written'
);

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-admin'),
    'Theater',
    'the event category follows the admin insert'
);

SELECT lives_ok(
    $$ UPDATE category_overrides SET category = 'Music & Concerts'
       WHERE source_uid = 'ac-existing' $$,
    'an admin can update an override written by someone else'
);

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-existing'),
    'Music & Concerts',
    'the event category follows the admin update'
);

SELECT lives_ok(
    $$ DELETE FROM category_overrides WHERE source_uid = 'ac-existing' $$,
    'an admin can delete a pre-existing override'
);

SELECT is(
    (SELECT count(*)::int FROM category_overrides WHERE source_uid = 'ac-existing'),
    0,
    'the admin delete removes the override'
);

RESET ROLE;

-- With the override gone, the next writer's value stands (the nightly Build).
UPDATE events SET category = 'Community' WHERE source_uid = 'ac-existing';

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-existing'),
    'Community',
    'after the delete the feed category wins on the next write'
);

SELECT is(
    (SELECT category FROM events WHERE source_uid = 'ac-admin'),
    'Theater',
    'the admin override still relabels its event'
);

SELECT * FROM finish();
ROLLBACK;
