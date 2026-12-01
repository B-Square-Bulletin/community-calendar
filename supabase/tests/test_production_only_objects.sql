-- Issue #339: objects that existed only in production are gone, and the
-- unique indexes that replace the dropped duplicates still serve the two
-- lookups that used them (load-events upsert, my-picks token lookup).
-- Issue #341: the explicit duplicate of the source_uid constraint index is
-- gone too, leaving only events_source_uid_key.
--
-- Run: supabase test db supabase/tests/
-- Or:  make test-sql

BEGIN;
SELECT plan(13);

SELECT hasnt_function(
    'public', 'get_source_counts', ARRAY['text'],
    'get_source_counts is dropped'
);

SELECT hasnt_function(
    'public', 'refresh_source_names_v2', ARRAY['text'],
    'refresh_source_names_v2 is dropped'
);

SELECT hasnt_index(
    'public', 'events', 'events_source_source_uid_key',
    'the redundant (source, source_uid) index is dropped'
);

SELECT hasnt_index(
    'public', 'feed_tokens', 'feed_tokens_token_idx',
    'the duplicate feed token index is dropped'
);

SELECT hasnt_index(
    'public', 'events', 'events_source_uid_unique',
    'the duplicate source_uid index is dropped'
);

SELECT has_index(
    'public', 'events', 'events_source_uid_key',
    'the source_uid constraint index remains'
);

SELECT index_is_unique(
    'public', 'events', 'events_source_uid_key',
    'the source_uid constraint index is unique'
);

SELECT has_index(
    'public', 'feed_tokens', 'feed_tokens_token_key',
    'the token unique index remains'
);

SELECT index_is_unique(
    'public', 'feed_tokens', 'feed_tokens_token_key',
    'the token index is unique'
);

INSERT INTO events (city, title, start_time, source, source_uid)
VALUES ('test_339', 'First', now(), 'Source A', 'uid-339');

SELECT is(
    (SELECT count(*)::int FROM events WHERE source_uid = 'uid-339'),
    1,
    'the first upsert inserts one row'
);

-- The load-events shape: conflict target is source_uid alone.
INSERT INTO events (city, title, start_time, source, source_uid)
VALUES ('test_339', 'Upserted', now(), 'Source B', 'uid-339')
ON CONFLICT (source_uid) DO UPDATE SET title = EXCLUDED.title;

SELECT is(
    (SELECT title FROM events WHERE source_uid = 'uid-339'),
    'Upserted',
    'a load-events upsert still resolves its conflict on source_uid'
);

SELECT is(
    (SELECT count(*)::int FROM events WHERE source_uid = 'uid-339'),
    1,
    'the upsert updates the row instead of adding a second'
);

INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES (
    '00000000-0000-0000-0000-000000000339',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'pgtap-339@example.invalid'
);

INSERT INTO feed_tokens (user_id, token)
VALUES (
    '00000000-0000-0000-0000-000000000339',
    '00000000-0000-0000-0000-000000000133'
);

-- The my-picks shape: equality lookup on token.
SELECT is(
    (SELECT user_id FROM feed_tokens
     WHERE token = '00000000-0000-0000-0000-000000000133'),
    '00000000-0000-0000-0000-000000000339'::uuid,
    'the my-picks token lookup still returns the owner'
);

SELECT * FROM finish();  -- noqa: AM04
ROLLBACK;
