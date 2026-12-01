# 0026. Capture Rows Are Readable Only by Their Owner

Date: 2026-11-29

## Status

Accepted

## Context

A poster or audio capture is stored as an ordinary `events` row with
`source = 'poster_capture'`, plus a `transcript` column holding the transcribed
audio and a `source_uid` of `poster_capture:<user-id>:<uuid>` written by the
`capture-event` edge function. The row is created on behalf of a signed-in user
and a Pick is saved for them, so it is their content, not a calendar listing.

The base table's SELECT policy was `USING (true)`. Anyone holding the anon key
could page through `events` and read every capture, its transcript, and the
capturing user's id — all of it material the public calendar never intended to
publish. The public read model (`deduplicated_events`) already filters
captures out, so the view and the table disagreed about what is public. The
view's filter hides a row from that view only; it never protected the table.

Two readers must keep working. The owner's Picks view embeds the event
(`picks?select=*,events(*)`) as the signed-in user, so it needs the capture row
visible through `events` RLS. The `my-picks` edge function reads with the
service role, which bypasses RLS, so it must apply the same ownership boundary
itself.

## Decision

The `events` SELECT policy allows ordinary rows to everyone and a
`poster_capture` row only to the user named in its `source_uid`:

```sql
source IS DISTINCT FROM 'poster_capture'
OR (
  auth.uid() IS NOT NULL
  AND source_uid LIKE 'poster_capture:' || auth.uid()::text || ':%'
)
```

1. **The `poster_capture:<user-id>:<uuid>` prefix is a contract.** The policy
   parses ownership out of it, so the capture function must keep writing it and
   nothing else may write a `poster_capture` row with a different shape. The
   contract is recorded in `supabase/ddl/02_events.sql` next to the policy.

2. **Malformed capture rows fail closed.** A capture with a NULL or
   unparseable `source_uid` matches no owner and is visible only to the service
   role. Nothing silently becomes public because its key is wrong.

3. **Ordinary rows, including rows with a NULL `source`, stay public.** The
   check is `IS DISTINCT FROM`, not `<>`, so an unscoped or legacy row is not
   hidden by accident.

4. **INSERT and DELETE policies are unchanged.** Captures are still written by
   the service role, and event deletion stays an admin action.

5. **The public read model is unchanged.** `deduplicated_events` keeps its
   `source IS DISTINCT FROM 'poster_capture'` filter, so the view and the base
   table now agree. The view is not `security_invoker`; its own filter, not RLS,
   is what keeps captures out of it.

6. **No data backfill and no frontend change.** The capture function has always
   written that `source_uid` shape, so existing captures already satisfy the
   policy. The old frontend only reads public events and its own Picks, and the
   new frontend never relies on reading another user's capture.

7. **Picks and their readers enforce the same boundary.** A Pick may only name
   an event the picker can see, so a guessed capture id cannot be inserted;
   `my-picks` filters any pre-existing Pick that points at another user's
   capture because it reads with the service role. A capture-derived
   enrichment keeps the capture key only for the owner and is owner-readable,
   so an enrichment cannot become a side channel for the owner's id or note.

## Consequences

- The anon key and any other signed-in account get zero rows — and no
  transcript — for a capture they do not own.
- The owner still sees the capture through the `events` embed in Picks, so the
  "turn my capture into a Pick" flow keeps working.
- `my-picks` reads every row with the service role but returns only events the
  token's owner may see; another user's capture is filtered out.
- The ownership rule lives in a string prefix rather than a column or a
  foreign key. A future change to the capture key must change the policy with
  it; the pgTAP suite (`test_owner_only_captures.sql`) fails if it does not.
- The policy adds a `LIKE` comparison per scanned row. Ordinary rows short-
  circuit on the first arm, so the cost is limited to capture rows.

## Alternatives Considered

- **A separate `captures` table.** Cleanest separation, but it moves the insert
  path, the Picks foreign key, and the public-view filter, and needs a backfill
  for content that already works. The risk being fixed is exposure, not layout.
- **An `owner_id` column on `events`.** Explicit ownership, but it is a schema
  change plus a backfill, and the key already exists in `source_uid`.
- **Relying on the public view only.** That is the status quo defect: the view
  hid captures from the calendar, while the table served them over REST.
- **Keeping captures readable to `authenticated`.** Any signed-in account can
  be created by open signup, so "signed in" is not an ownership boundary.
