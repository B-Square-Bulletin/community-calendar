# 0028. Enrichments Outlive the Event Row

Date: 2026-11-29

## Status

Accepted

## Context

An Enrichment is a curator's additions and overrides for one event: a
recurrence rule, notes, a corrected description or location, categories, and a
URL. It also stores snapshot columns (`title`, `start_time`, `city`,
`curator_name`) copied from the event at creation, so the row documents what the
curator edited.

The table's `event_id` was `REFERENCES events(id) ON DELETE CASCADE`. The
nightly build's stale sweep (`delete_stale_events`, ADR 0017) deletes an event
row whenever its Source no longer lists it — including when a source's output
churns, a date is re-published under a new event id, or an ordinary outage
looks like a quiet Source. Every such deletion destroyed the curator's
recurrence and notes with no trace. The same failure had already been fixed for
Category overrides (ADR-level design in
`20260722200000_durable_category_overrides.sql`): a durable key, `ON DELETE SET
NULL`, and a re-attach trigger.

Two facts shape the design. `events.source_uid` is `UNIQUE`, so it identifies an
event across re-creation. Enrichments are per curator: the table is
`UNIQUE(event_id, curator_id)`, and the pick editor upserts on that pair without
knowing anything about a durable key.

## Decision

1. **`source_uid` becomes the durable key.** It is added to
   `event_enrichments`, backfilled from the linked event, and covered by a
   unique index on `(source_uid, curator_id)`. The same event may carry one
   enrichment per curator, so the key needs the curator; a `source_uid` alone is
   not unique here, unlike `category_overrides`.

2. **A `BEFORE INSERT OR UPDATE OF event_id` trigger copies the key from the
   event.** Writers keep sending only `event_id`, as the pick editor does. A
   client-supplied `source_uid` is overwritten when the event is known, so the
   key cannot drift from the event it points at. A capture key
   (`poster_capture:<user-id>:<uuid>`) is copied only for the capture's owner
   or a service-role write, and a capture-derived enrichment is owner-readable;
   a non-owner cannot use the lookup to publish the owner's id.

3. **The foreign key is `ON DELETE SET NULL`.** Deleting the event detaches the
   enrichment instead of destroying it. The snapshot columns make the detached
   row readable, which is what the table's header always claimed ("self-
   standing").

4. **An events-side `AFTER INSERT OR UPDATE OF source_uid` trigger re-attaches.**
   It mirrors `reattach_category_override()`: it sets `event_id` on any
   enrichment whose durable key matches the event's `source_uid`, guarded by
   `pg_trigger_depth() > 1` so the write it makes on `event_enrichments` cannot
   recurse. It must be `AFTER`, because during `BEFORE INSERT` the events row
   does not exist yet and the foreign key would reject the update.

5. **The my-picks feed needs no change.** It selects enrichments by
   `curator_id` and `event_id IN (picked event ids)` and keys the result map by
   `event_id`. Once the trigger re-attaches, the existing query applies the
   enrichment again. A detached enrichment is not in a feed until its event
   returns, which is the intended behavior: a detached row belongs to a pick
   that the cascade also removed.

6. **No data backfill beyond the key.** Enrichments already cascade-deleted
   cannot be recovered; this decision protects future ones.

## Consequences

- A curator's recurrence, notes, and overrides survive an event row churning
  under the same `source_uid`, and the my-picks feed renders them again after
  the event reappears.
- A detached enrichment has `event_id IS NULL`, keeps its snapshots and
  `source_uid`, and stays publicly readable and curator-editable through the
  existing RLS policies. Nothing in the UI lists detached rows today.
- `updated_at` is unchanged by a detach or a re-attach: the touch trigger only
  advances on feed-rendered content columns, so a re-attached feed is not marked
  as modified.
- Enrichments for an event whose `source_uid` is NULL (for example a
  `poster_capture` row, whose key is unique per capture) are backfilled with
  NULL and cannot re-attach. They still detach instead of cascade-deleting.
- The `(source_uid, curator_id)` unique index rejects a second enrichment for
  the same curator and durable key. That can only be reached by writing
  `source_uid` by hand; the pick editor's key is `(event_id, curator_id)`.

## Alternatives Considered

- **Keep `ON DELETE CASCADE` and rely on the build to avoid churn.** That is
  the status quo defect: the sweep is correct to delete a row a Source no longer
  lists, so the fix belongs in what survives the deletion.
- **A separate `enrichment_snapshots` archive table.** Survives deletion without
  a key, but re-attaching then needs a matching rule anyway, and the feed would
  need a second query. The durable key is the matching rule.
- **Keying on `(event_title, start_time)`.** No uniqueness guarantee, breaks on
  a curator edit, and the source uid already exists and is unique.
- **Fixing the events side (never delete, soft-delete).** A much larger change
  to the sweep and every reader, and out of scope; ADR 0017 deliberately keeps
  hard deletion.
