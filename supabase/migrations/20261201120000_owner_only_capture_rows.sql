-- Capture rows are owner-readable only (ADR 0026).
--
-- A `poster_capture` row carries a transcript and the capturing user's
-- identity, but the blanket public SELECT policy made all of it readable over
-- REST. The public event view deliberately excluded captures; the base table
-- now agrees. Ownership is the documented `poster_capture:<user-id>:<uuid>`
-- prefix in `source_uid` (written by the capture-event edge function).
--
-- Ordinary rows stay public, including rows with a NULL source. A capture whose
-- source_uid is NULL or malformed matches no owner, so it fails closed to
-- service-role reads only.
--
-- INSERT and DELETE policies are unchanged.

DROP POLICY IF EXISTS "Anyone can read events" ON public.events;
DROP POLICY IF EXISTS "Ordinary events are public; captures are owner-only"
  ON public.events;

CREATE POLICY "Ordinary events are public; captures are owner-only"
  ON public.events FOR SELECT
  USING (
    source IS DISTINCT FROM 'poster_capture'
    OR (
      auth.uid() IS NOT NULL
      AND source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
    )
  );

-- A Pick must not become a read path around the policy above. A user can pick
-- only an event they can see, so a guessed capture id is rejected at insert
-- time; the my-picks feed separately filters pre-existing picks.
DROP POLICY IF EXISTS "Users can insert own picks" ON public.picks;
CREATE POLICY "Users can insert own picks"
  ON public.picks FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1
      FROM public.events e
      WHERE e.id = picks.event_id
        AND (
          e.source IS DISTINCT FROM 'poster_capture'
          OR (
            auth.uid() IS NOT NULL
            AND e.source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
          )
        )
    )
  );
