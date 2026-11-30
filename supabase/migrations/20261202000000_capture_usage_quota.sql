-- Per-user capture quota: 20 model-backed extractions per UTC day.
--
-- capture-event mode=extract forwards posters and audio to Anthropic and
-- OpenAI Whisper with the project's keys. A signed-in user (ADR 0020) could
-- still spend those accounts without bound, so each extraction first consumes
-- one unit from this table. ADR 0027 records the limit.
--
-- The counter is keyed by (user_id, UTC day). The RPC increments it with one
-- INSERT ... ON CONFLICT statement, so it is atomic under concurrent uploads
-- and the limit lives in exactly one place. RLS is on with no policies and
-- EXECUTE is revoked from PUBLIC/anon/authenticated: only the capture-event
-- function's service-role client may consume a quota.

CREATE TABLE IF NOT EXISTS public.capture_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

ALTER TABLE public.capture_usage ENABLE ROW LEVEL SECURITY;

-- Defense in depth on top of RLS: Supabase's default privileges grant anon and
-- authenticated full table access, and a future policy or RLS mistake must not
-- expose usage rows. Only the service role writes or reads here.
REVOKE ALL ON TABLE public.capture_usage FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_capture_quota(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH consumed AS (
    INSERT INTO public.capture_usage AS usage (user_id, day, count)
    VALUES (p_user_id, (now() AT TIME ZONE 'UTC')::date, 1)
    ON CONFLICT (user_id, day) DO UPDATE
      SET count = usage.count + 1
      WHERE usage.count < 20
    RETURNING true
  )
  SELECT EXISTS (SELECT 1 FROM consumed);
$$;

REVOKE EXECUTE ON FUNCTION public.consume_capture_quota(uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.consume_capture_quota(uuid)
  TO service_role;
