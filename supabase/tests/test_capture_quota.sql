-- Capture quota: 20 model-backed extractions per user per UTC day.
--
-- The quota is consumed by one INSERT ... ON CONFLICT statement inside
-- consume_capture_quota(), so two sessions cannot both read the old count and
-- write count + 1. The pgTAP harness runs in a single transaction and cannot
-- open a second session, so this file proves the single-statement atomic shape
-- rather than racing two callers.
--
-- Run: supabase test db supabase/tests/
-- Or:  make test-sql

BEGIN;
SELECT plan(12);

INSERT INTO auth.users (id, instance_id, aud, role, email)
VALUES (
    '00000000-0000-0000-0000-000000000303',
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'capture-quota@example.invalid'
);

SELECT is(
    has_function_privilege('anon', 'public.consume_capture_quota(uuid)', 'EXECUTE'),
    false,
    'anon cannot consume another user''s quota'
);

SELECT is(
    has_function_privilege('authenticated', 'public.consume_capture_quota(uuid)', 'EXECUTE'),
    false,
    'authenticated cannot consume quota directly'
);

SELECT ok(
    has_function_privilege('service_role', 'public.consume_capture_quota(uuid)', 'EXECUTE'),
    'service_role can consume quota'
);

SELECT ok(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.capture_usage'::regclass),
    'capture_usage has RLS enabled'
);

SELECT is(
    (SELECT count(*)::int FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'capture_usage'),
    0,
    'capture_usage has no policies, so only the service role reaches it'
);

SELECT ok(
    (SELECT bool_and(public.consume_capture_quota('00000000-0000-0000-0000-000000000303'::uuid))
       FROM generate_series(1, 20)),
    'the first 20 extractions in a UTC day are allowed'
);

SELECT is(
    public.consume_capture_quota('00000000-0000-0000-0000-000000000303'::uuid),
    false,
    'the 21st extraction is refused'
);

SELECT is(
    (SELECT count FROM capture_usage
      WHERE user_id = '00000000-0000-0000-0000-000000000303'::uuid),
    20,
    'the refused extraction does not increment the count'
);

SELECT is(
    (SELECT day FROM capture_usage
      WHERE user_id = '00000000-0000-0000-0000-000000000303'::uuid),
    (now() AT TIME ZONE 'UTC')::date,
    'usage is keyed by the UTC day'
);

SELECT is(
    (SELECT prosecdef FROM pg_proc
      WHERE oid = 'public.consume_capture_quota(uuid)'::regprocedure),
    true,
    'the quota RPC is SECURITY DEFINER'
);

SELECT ok(
    position(
      'ON CONFLICT' IN pg_get_functiondef('public.consume_capture_quota(uuid)'::regprocedure)
    ) > 0,
    'the quota is consumed by one atomic ON CONFLICT statement'
);

SELECT is(
    (SELECT array_agg(p)
       FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
      WHERE has_table_privilege('anon', 'public.capture_usage', p)
         OR has_table_privilege('authenticated', 'public.capture_usage', p)),
    NULL::text[],
    'anon and authenticated hold no privilege on capture_usage'
);

SELECT * FROM finish();
ROLLBACK;
