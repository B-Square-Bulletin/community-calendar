# 0025. Writes That Change the Shared Calendar Require an Admin

Date: 2026-11-29

## Status

Accepted. Extends [0021](0021-admin-only-feed-previews-over-public-urls.md);
applies the same gate to a write the UI already treated as admin-only.

## Context

The category pencil on an event card is rendered only when the signed-in user
is an admin (`xmlui/components/EventCard.xmlui`). The database disagreed.
`category_overrides` accepted any signed-in user's INSERT for a row whose
`curator_id` was that user, and any UPDATE of their own rows. The UI never
offered that action to a non-admin, so the only thing stopping a visitor with
the publishable key (ADR 0019) from relabelling every event was the absence of
a button.

The consequence is not cosmetic. `apply_category_override()` forces the value
onto `events.category` on every insert and update, and `enforce_category_override()`
re-asserts it on every later write, so one REST POST relabels an event for
every visitor and survives the nightly Build. The same table is the classifier's
few-shot corpus (`scripts/classify_events_anthropic.py`), so a planted override
also teaches the classifier to repeat the mistake.

Two properties make this a policy question rather than a bug fix. First, an
override is not a per-user preference — it is a shared, curator-visible edit.
Second, the two roles the project already has (ordinary signed-in user, admin
in `admin_users`) cover the need: the people who curate categories are admins
today.

## Decision

**A write that changes the shared calendar requires an admin.** The rule is
enforced in the database, not only in the client, because the client is one
caller among many.

1. **`category_overrides` INSERT, UPDATE and DELETE require `auth.uid()` to
   appear in `admin_users`.** The admin predicate is the one the `events`
   DELETE policy already uses. The update policy covers any row, not just the
   caller's own, so an admin can correct or remove an override somebody else
   created.
2. **SELECT stays public.** The nightly classifier reads the table with the
   publishable key, and an override was never private: it changes what every
   visitor sees.
3. **A DELETE policy is added.** Undoing an abusive override is an admin
   action, and before this decision the table had no delete path at all.
4. **The enforcement triggers are unchanged.** `apply_category_override()`,
   `enforce_category_override()` and `reattach_category_override()` keep their
   behaviour, including durability across event churn
   (`20260722200000_durable_category_overrides.sql`). Only who may write changes.
5. **The UI gate stays.** Hiding the pencil is still how a non-admin learns
   they cannot do this; the policy is what makes it true.
6. **A per-user curator action that is visible to everyone must say so
   explicitly.** Any future feature in this shape — a saved filter everyone
   sees, a label on a shared row — states in its own ADR whether it is
   per-user or shared, and if shared, who may write it. Per-user preferences
   live under their owner's id and need no admin.

## Consequences

- A signed-in non-admin's INSERT now fails with `42501`; UPDATE and DELETE
  match zero rows under RLS. The event's category is unchanged.
- Deleting an override does not itself restore the previous label: the event
  keeps the override value until the next write of `category`, when the
  feed/classifier value applies again. The nightly Build is that write.
- Overrides written before this change are untouched and still apply. They can
  be inspected as before and removed by an admin.
- Admin actions are still unaudited at the row level; the table records
  `curator_id` and `created_at` only, and that is unchanged here.
- `supabase/tests/test_admin_only_category_overrides.sql` pins each role and
  operation, including the event category following the write and the
  pre-existing row surviving a non-admin's attempts.
- Any other write that turns out to change the shared calendar needs the same
  gate; this ADR is the precedent to cite.

## Alternatives Considered

- **Keep the client gate only.** Rejected: the publishable key is public
  (ADR 0019), and a REST caller never renders the card.
- **Require a signed-in user plus an ownership check (the previous rule).**
  Rejected: it authorizes the write by who is asking, when the effect is on
  everyone's calendar.
- **Restrict SELECT to admins as well.** Rejected: it breaks the classifier's
  few-shot read and hides public data that was never secret.
- **Add an "editor" role between user and admin.** Rejected for now: no
  account needs it, and `admin_users` already names the people who curate.
  Revisit if a non-admin curator is ever onboarded.
- **Move overrides to a per-user table and merge at read time.** Rejected: it
  replaces a durable-key design that already survives event churn, and the
  classifier's corpus would still need a decision about whose example wins.
