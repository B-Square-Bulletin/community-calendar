-- A curator's Enrichment outlives a churned event row: deleting the event
-- detaches the enrichment (event_id NULL) but keeps its durable source key and
-- snapshots; re-creating an event under the same source_uid re-attaches it, so
-- the my-picks feed (which looks enrichments up by event_id) applies it again.
--
-- Run: supabase test db supabase/tests/
-- Or:  make test-sql

BEGIN;
SELECT plan(17);

-- ============================================================================
-- Shape
-- ============================================================================
SELECT has_column(
    'public', 'event_enrichments', 'source_uid',
    'event_enrichments carries the durable source key'
);

SELECT has_trigger(
    'public', 'events', 'on_event_enrichment_reattach',
    'events re-attach a detached enrichment by durable key'
);

-- ============================================================================
-- Seed one event + one enrichment, remembering the original event id
-- ============================================================================
INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES (
    '33333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'durable@example.invalid'
);

INSERT INTO events (city, title, start_time, source_uid)
VALUES ('test_durable_enrichments', 'Churned Event', '2031-01-01T18:00:00Z', 'tde-event');

CREATE TEMP TABLE t07_old_event AS
SELECT id FROM events WHERE source_uid = 'tde-event';

INSERT INTO event_enrichments (
    event_id, curator_id, rrule, notes, title, start_time, city, curator_name
)
SELECT
    id, '33333333-3333-3333-3333-333333333333', 'FREQ=WEEKLY',
    'Curator notes', 'Churned Event', '2031-01-01T18:00:00Z',
    'test_durable_enrichments', 'Curator'
FROM events WHERE source_uid = 'tde-event';

SELECT is(
    (SELECT source_uid FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'tde-event',
    'insert copies the durable key from the event'
);

-- ============================================================================
-- Deleting the event detaches instead of cascading
-- ============================================================================
DELETE FROM events WHERE source_uid = 'tde-event';

SELECT ok(
    EXISTS (
        SELECT 1 FROM event_enrichments
        WHERE curator_id = '33333333-3333-3333-3333-333333333333'
    ),
    'deleting the event leaves the enrichment row in place'
);

SELECT is(
    (SELECT event_id FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    NULL,
    'the detached enrichment is linked to no event'
);

SELECT is(
    (SELECT source_uid FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'tde-event',
    'the durable key survives the detach'
);

SELECT is(
    (SELECT rrule FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'FREQ=WEEKLY',
    'the recurrence snapshot survives the detach'
);

SELECT is(
    (SELECT notes FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'Curator notes',
    'the notes snapshot survives the detach'
);

SELECT is(
    (SELECT curator_name FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'Curator',
    'the attribution snapshot survives the detach'
);

SELECT is(
    (SELECT title FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'Churned Event',
    'the title snapshot survives the detach'
);

SELECT is(
    (SELECT start_time FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    '2031-01-01T18:00:00Z'::timestamptz,
    'the start-time snapshot survives the detach'
);

SELECT is(
    (SELECT city FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'test_durable_enrichments',
    'the city snapshot survives the detach'
);

-- ============================================================================
-- Re-creating the event under the same durable key re-attaches it
-- ============================================================================
INSERT INTO events (city, title, start_time, source_uid)
VALUES ('test_durable_enrichments', 'Churned Event', '2031-01-01T18:00:00Z', 'tde-event');

SELECT ok(
    (SELECT event_id FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333')
    IS DISTINCT FROM (SELECT id FROM t07_old_event),
    'the re-created event is a different row id'
);

SELECT is(
    (SELECT event_id FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    (SELECT id FROM events WHERE source_uid = 'tde-event'),
    're-creating the durable key re-attaches the enrichment'
);

-- ============================================================================
-- Backfill: a row that predates the durable key derives it from its event
-- ============================================================================
-- Simulate a pre-migration row, then run the migration's backfill statement.
UPDATE event_enrichments
SET source_uid = NULL
WHERE curator_id = '33333333-3333-3333-3333-333333333333';

UPDATE event_enrichments ee
SET source_uid = e.source_uid
FROM events e
WHERE ee.event_id = e.id AND ee.source_uid IS NULL;

SELECT is(
    (SELECT source_uid FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'),
    'tde-event',
    'the backfill derives the durable key from the linked event'
);

-- ============================================================================
-- The durable key is unique per curator
-- ============================================================================
SELECT throws_ok(
    $$ INSERT INTO event_enrichments (curator_id, source_uid, notes)
       VALUES (
           '33333333-3333-3333-3333-333333333333', 'tde-event', 'duplicate'
       ) $$,
    '23505',
    NULL,
    'a second enrichment with the same durable key and curator is rejected'
);

-- ============================================================================
-- The my-picks lookup (curator_id + event_id) finds the re-attached row
-- ============================================================================
INSERT INTO picks (user_id, event_id)
SELECT '33333333-3333-3333-3333-333333333333', id
FROM events WHERE source_uid = 'tde-event';

SELECT is(
    (SELECT count(*)::int FROM event_enrichments
     WHERE curator_id = '33333333-3333-3333-3333-333333333333'
       AND event_id IN (
           SELECT event_id FROM picks
           WHERE user_id = '33333333-3333-3333-3333-333333333333'
       )),
    1,
    'the my-picks enrichment lookup applies the re-attached row'
);

SELECT * FROM finish();  -- noqa: AM04
ROLLBACK;
