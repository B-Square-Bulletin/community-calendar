-- Picks table - stores user's picked events

CREATE TABLE IF NOT EXISTS picks (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  event_id bigint REFERENCES events(id) ON DELETE CASCADE NOT NULL,
  created_at timestamptz DEFAULT now(),
  UNIQUE(user_id, event_id)
);

-- Enable Row Level Security
ALTER TABLE picks ENABLE ROW LEVEL SECURITY;

-- Users can only view their own picks
CREATE POLICY "Users can view own picks"
  ON picks FOR SELECT
  USING (auth.uid() = user_id);

-- Users can only insert their own picks, and only for an event they can see.
-- A capture row is visible only to its owner (ADR 0026), so a guessed capture
-- id cannot be turned into a pick and read back through the my-picks feed.
CREATE POLICY "Users can insert own picks"
  ON picks FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM events e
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

-- Users can only delete their own picks
CREATE POLICY "Users can delete own picks"
  ON picks FOR DELETE
  USING (auth.uid() = user_id);
