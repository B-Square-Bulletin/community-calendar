// tests/js/virtual-occurrence-picks.test.js — a curator's recurring series
// shows later occurrences as virtual rows with a synthetic `enrichment-…` id.
// Picks are stored against real event rows, so the rendered card must resolve
// its virtual occurrence to the enrichment's linked event id. Otherwise
// bookmarking week 2 posts a synthetic id (rejected by the picks FK) and the
// bookmark never lights up.
'use strict';
import { describe, it, expect, beforeEach } from 'vitest';
import { loadShipped, readShipped } from './load-shipped.js';

loadShipped({ url: 'https://example.com/?city=bloomington' });

const EVENT_ID = 7;

function routeRow(overrides = {}) {
  return Object.assign(
    {
      id: EVENT_ID,
      title: 'Concert',
      start_time: '2026-09-19T18:00:00.000Z',
      source: 'Venue',
      source_urls: { Venue: 'https://venue.example/7' },
      duplicate_group: null,
      merged_ids: [EVENT_ID],
      city: 'bloomington',
    },
    overrides
  );
}

// The shape expandEnrichments emits: a synthetic id plus the enrichment's
// foreign key to the stored event.
function occurrence(overrides = {}) {
  return Object.assign(
    {
      id: 'enrichment-12-2026-09-26T18:00:00.000Z',
      title: 'Concert',
      start_time: '2026-09-26T18:00:00.000Z',
      source: 'Picks: jon',
      rrule: 'FREQ=WEEKLY;BYDAY=SA',
      _enrichment_id: 12,
      _enrichment_event_id: EVENT_ID,
      _enrichment_is_original_occurrence: false,
    },
    overrides
  );
}

function cardAt(cards, startTime) {
  return cards.find((c) => c.start_time === startTime);
}

beforeEach(() => {
  window.clearDedupeCache();
});

describe('a virtual recurrence occurrence resolves to its stored event', () => {
  it('maps a linked occurrence card to the enrichment event id', () => {
    const cards = window.dedupeEvents(window.combineEvents([routeRow()], [occurrence()]));
    const card = cardAt(cards, '2026-09-26T18:00:00.000Z');

    expect(card.id).toContain('enrichment-');
    expect(window.eventMergedIds(card)).toEqual([EVENT_ID]);
    expect(window.isEventPicked(window.eventMergedIds(card), [{ event_id: EVENT_ID }])).toBe(true);
  });

  it('lights the bookmark on every occurrence of the series, including the original', () => {
    const cards = window.dedupeEvents(
      window.combineEvents(
        [routeRow()],
        [
          occurrence({
            id: 'enrichment-12-2026-09-19T18:00:00.000Z',
            _enrichment_is_original_occurrence: true,
          }),
          occurrence(),
        ]
      )
    );
    const picks = [{ event_id: EVENT_ID }];

    // One merged card for the original slot, one virtual card for week 2.
    expect(cards).toHaveLength(2);
    cards.forEach((card) => {
      expect(window.isEventPicked(window.eventMergedIds(card), picks)).toBe(true);
    });
  });

  it('unpicking from any occurrence targets the same stored event id', () => {
    const cards = window.dedupeEvents(
      window.combineEvents(
        [routeRow()],
        [
          occurrence({
            id: 'enrichment-12-2026-09-19T18:00:00.000Z',
            _enrichment_is_original_occurrence: true,
          }),
          occurrence(),
        ]
      )
    );

    expect(new Set(cards.map((c) => window.eventPickId(c)))).toEqual(new Set([EVENT_ID]));
  });

  it('is not pickable when the occurrence has no linked event', () => {
    const unlinked = occurrence({
      id: 'enrichment-13-2026-10-03T18:00:00.000Z',
      start_time: '2026-10-03T18:00:00.000Z',
      _enrichment_id: 13,
      _enrichment_event_id: null,
    });
    const cards = window.dedupeEvents(window.combineEvents([], [unlinked]));
    const card = cardAt(cards, '2026-10-03T18:00:00.000Z');

    expect(window.eventMergedIds(card)).toEqual([]);
    expect(window.eventPickId(card)).toBe(null);
    expect(window.isEventPickable(card)).toBe(false);
  });

  it('never hands a synthetic id to the picks API', () => {
    const cards = window.dedupeEvents(window.combineEvents([routeRow()], [occurrence()]));
    const card = cardAt(cards, '2026-09-26T18:00:00.000Z');

    const pickId = window.eventPickId(card);
    expect(pickId).toBe(EVENT_ID);
    expect(String(pickId)).not.toContain('enrichment-');
  });
});

describe('the bookmark control uses the resolved pick id', () => {
  it('hides the bookmark when the occurrence has no linked event', () => {
    const card = readShipped('components/EventCard.xmlui');
    expect(card).toContain('window.isEventPickable($props.event)');
  });

  it('posts the resolved event id, never the synthetic card id', () => {
    const globals = readShipped('Globals.xs');
    expect(globals).toContain('window.eventPickId(event)');
    expect(globals).toContain('event_id: pickId');
    expect(globals).not.toContain('event_id: event.id');
  });
});
