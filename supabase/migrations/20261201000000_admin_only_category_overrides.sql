-- Admin-only category overrides (ADR 0025)
--
-- An override rewrites events.category for every visitor, and the table
-- doubles as the classifier's few-shot corpus. The previous policies let any
-- signed-in user write an override for themselves, so hiding the pencil icon
-- in the UI was the only defence. Require an admin instead.
--
-- SELECT stays public: the classifier reads this table with the publishable
-- key. The apply/enforce/reattach triggers are unchanged.

DROP POLICY IF EXISTS "Auth users can insert overrides" ON category_overrides;
DROP POLICY IF EXISTS "Auth users can update own overrides" ON category_overrides;
DROP POLICY IF EXISTS "Admin users can insert overrides" ON category_overrides;
DROP POLICY IF EXISTS "Admin users can update overrides" ON category_overrides;
DROP POLICY IF EXISTS "Admin users can delete overrides" ON category_overrides;

CREATE POLICY "Admin users can insert overrides"
  ON category_overrides FOR INSERT
  WITH CHECK (auth.uid() IN (SELECT user_id FROM admin_users));

CREATE POLICY "Admin users can update overrides"
  ON category_overrides FOR UPDATE
  USING (auth.uid() IN (SELECT user_id FROM admin_users));

-- The delete path is how an abusive override gets undone.
CREATE POLICY "Admin users can delete overrides"
  ON category_overrides FOR DELETE
  USING (auth.uid() IN (SELECT user_id FROM admin_users));
