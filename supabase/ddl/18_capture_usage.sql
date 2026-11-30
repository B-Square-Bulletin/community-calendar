-- Capture usage: per-user model-call quota for poster and audio extraction
--
-- Why this exists: capture-event mode=extract spends the project's Anthropic
-- and OpenAI Whisper keys. ADR 0020 required a signed-in user; ADR 0027 sets
-- the daily limit (20 model-backed extractions per user per UTC day) that
-- ADR 0020 deferred. The capture-event function consumes one unit after auth
-- and before any model request, and returns 429 with Retry-After when the
-- quota is exhausted.
--
-- The table is service-role only: RLS is enabled with no policies, and
-- EXECUTE on consume_capture_quota is revoked from PUBLIC, anon and
-- authenticated. The counter row is keyed by user and UTC day, so a new row
-- appears each day; old rows are inert and safe to keep for usage history.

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

-- Increment and allow in one statement. ON CONFLICT takes the row lock, so two
-- concurrent uploads cannot both read 19 and write 20; the second update sees
-- the committed count. The WHERE keeps a refused call from incrementing, and
-- the CTE's emptiness becomes the boolean false.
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
