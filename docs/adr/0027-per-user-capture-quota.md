# 0027. Per-User Capture Quota of 20 Model Calls per UTC Day

Date: 2026-11-29

## Status

Accepted

## Context

ADR 0020 required a signed-in user for `capture-event` extraction, closing the
unauthenticated spend path. Its own consequences section left the next hole
open: any signed-in user could spend the project's Anthropic and OpenAI Whisper
credits without limit, and signup is open. That decision explicitly deferred a
per-user quota to a separate ADR; this is that decision.

The quota check has to run before every model call, including the Whisper
transcription that precedes audio extraction. It also has to be atomic: a
read-then-write check lets two concurrent uploads both observe the last
remaining unit and exceed the cap. The count is naturally daily, and a UTC day
avoids per-user timezone configuration.

## Decision

**Allow 20 model-backed extractions per user per UTC day.** One extraction is
one `capture-event` request with `mode=extract`, whether it carries an image
or audio; commit mode makes no model call and is not counted.

**Store the counter in `capture_usage`, keyed by `(user_id, UTC day)`.** The
table has RLS enabled with no policies and no grants to `PUBLIC`, `anon` or
`authenticated`. Only the function's service-role client reaches it.

**Consume the quota with one atomic RPC.** `consume_capture_quota(p_user_id)`
is a `SECURITY DEFINER` SQL function whose `INSERT ... ON CONFLICT DO UPDATE
... WHERE usage.count < 20` increments and allows in a single statement, then
returns whether a row was consumed. The limit appears once, in that predicate,
so the function and its callers cannot disagree about it.

**Check after authentication and input validation, before the first model
request.** A refused request returns HTTP 429 with a `Retry-After` hint for the
next UTC midnight and a JSON error the capture dialogs render. If the quota RPC
errors or is missing, the function fails closed with 503 and makes no model
call; an unavailable quota store must not become free extraction.

## Consequences

- A single account can spend at most 20 Anthropic/Whisper calls per UTC day.
  Requests beyond that are cheap refusals with no outbound model traffic.
- The dialogs show the 429 message instead of a stuck spinner because the
  upload helper maps 429 to the server's error string (with a clear fallback).
- The quota RPC is a new deployment dependency: the migration must ship before
  the function, or every extraction fails closed with 503.
- Quota rows accumulate one per active user per day. They are small and useful
  as usage history; retention can be added later without changing the check.
- The pgTAP suite proves the allow/deny boundary and the single-statement
  `ON CONFLICT` shape. It cannot race two sessions inside its transaction, so
  true concurrency rests on PostgreSQL's row lock in `ON CONFLICT`, not on the
  test.

## Alternatives Considered

- **Read the count, compare, then increment.** Rejected: two concurrent
  requests can both pass the comparison. The single upsert is the decision.
- **A per-minute or burst limit.** Rejected: the budget risk is daily spend,
  and a per-minute limit would still allow an unbounded day.
- **Count in the edge function's memory or the client.** Rejected: the function
  is stateless and scales horizontally; a client-side count is advisory only.
- **Admin-only extraction.** Rejected in ADR 0020 and still wrong for the
  product: poster and audio capture are available to every signed-in user.
- **IP-based limits.** Rejected: shared networks would punish ordinary users,
  and an authenticated user id is the account that spends the credits.
