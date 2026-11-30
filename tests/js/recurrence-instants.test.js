// tests/js/recurrence-instants.test.js — ticket 09: expanded recurrence
// occurrences are real UTC instants, not the city's wall clock stamped with Z.
//
// WHY: rrule.js expands in a fake-UTC domain (wall clock treated as UTC) so the
// series keeps its local day and time. Leaking that fake-UTC into `start_time`
// made 19:00 render at 11:00 and a midnight series shift a day, so these pins
// assert hand-computed UTC literals for a fixed city (Santa Rosa, PST/PDT) and
// never the engine's own output.
'use strict';
import { describe, it, expect, beforeEach } from 'vitest';
import * as rrule from 'rrule';
import { loadShipped } from './load-shipped.js';

// The browser loads rrule 2.8.1 from the CDN (index.html); the vm harness
// needs the same library as a bare global.
global.rrule = rrule;

const TZ = 'America/Los_Angeles';
const win = loadShipped({
  cityFilter: 'santarosa',
  cities: { santarosa: { timezone: TZ } },
});

const FROM = '2026-02-01T00:00:00.000Z';
const TO = '2026-03-01T00:00:00.000Z';

// Stored enrichment: the original event was Wed 2026-02-04 19:00 PST
// (2026-02-05T03:00Z), two hours long.
function series(overrides) {
  return Object.assign(
    {
      id: 401,
      event_id: 77,
      title: 'Weekly Jam',
      start_time: '2026-02-05T03:00:00+00:00',
      end_time: '2026-02-05T05:00:00+00:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
      curator_name: 'jon',
      location: 'Cafe',
      city: 'santarosa',
    },
    overrides
  );
}

beforeEach(() => {
  win.clearDedupeCache();
});

describe('expandEnrichments emits real instants', () => {
  it('renders a 19:00 weekly series at 19:00 local every week', () => {
    const out = win.expandEnrichments([series({ id: 401 })], FROM, TO);

    // Wednesdays 19:00 PST = Thursdays 03:00Z.
    expect(out.map((e) => e.start_time)).toEqual([
      '2026-02-05T03:00:00.000Z',
      '2026-02-12T03:00:00.000Z',
      '2026-02-19T03:00:00.000Z',
      '2026-02-26T03:00:00.000Z',
    ]);
    expect(out.map((e) => win.utcToLocal(e.start_time, TZ).time)).toEqual([
      '19:00',
      '19:00',
      '19:00',
      '19:00',
    ]);
    expect(out.map((e) => win.utcToLocal(e.start_time, TZ).date)).toEqual([
      '2026-02-04',
      '2026-02-11',
      '2026-02-18',
      '2026-02-25',
    ]);
  });

  it('keeps a midnight-anchored series on its local calendar day', () => {
    const out = win.expandEnrichments(
      [
        series({
          id: 402,
          start_time: '2026-02-05T08:00:00+00:00', // Thu 2026-02-05 00:00 PST
          end_time: '2026-02-05T09:00:00+00:00',
          rrule: 'FREQ=WEEKLY;BYDAY=TH',
        }),
      ],
      FROM,
      TO
    );

    expect(out.map((e) => e.start_time)).toEqual([
      '2026-02-05T08:00:00.000Z',
      '2026-02-12T08:00:00.000Z',
      '2026-02-19T08:00:00.000Z',
      '2026-02-26T08:00:00.000Z',
    ]);
    expect(out.map((e) => win.utcToLocal(e.start_time, TZ).date)).toEqual([
      '2026-02-05',
      '2026-02-12',
      '2026-02-19',
      '2026-02-26',
    ]);
  });

  it('recomputes end_time as the original duration from each start', () => {
    const out = win.expandEnrichments([series({ id: 403 })], FROM, TO);

    // Two-hour series: each occurrence ends two hours after its real start.
    expect(out.map((e) => e.end_time)).toEqual([
      '2026-02-05T05:00:00.000Z',
      '2026-02-12T05:00:00.000Z',
      '2026-02-19T05:00:00.000Z',
      '2026-02-26T05:00:00.000Z',
    ]);
  });

  it('leaves end_time null when the enrichment has none', () => {
    const out = win.expandEnrichments([series({ id: 404, end_time: null })], FROM, TO);
    expect(out.map((e) => e.end_time)).toEqual([null, null, null, null]);
  });
});

describe('first occurrence still dedupes with the stored event', () => {
  it('collapses the original occurrence and keeps later ones separate', () => {
    const row = {
      id: 77,
      title: 'Weekly Jam',
      start_time: '2026-02-05T03:00:00+00:00',
      duplicate_group: 'cr9:g',
      merged_ids: [77],
      source: 'WFIU',
      source_urls: {},
      city: 'santarosa',
    };
    const out = win.expandEnrichments([series({ id: 405 })], FROM, TO);

    expect(out[0]._enrichment_is_original_occurrence).toBe(true);
    expect(out.map((e) => e._enrichment_is_original_occurrence)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    // Ticket 15 reads the occurrence -> event link; keep it on every occurrence.
    expect(out.map((e) => e._enrichment_event_id)).toEqual([77, 77, 77, 77]);

    const cards = win.dedupeEvents(win.combineEvents([row], out));
    expect(cards).toHaveLength(out.length);
    expect(cards.find((c) => c.id === 77)).toBeTruthy();
    expect(cards.find((c) => c.id === 77).rrule).toBe('FREQ=WEEKLY;BYDAY=WE');
  });
});

describe('Tonight includes a 19:00 occurrence', () => {
  it('keeps the evening occurrence inside the local day window', () => {
    const out = win.expandEnrichments([series({ id: 406 })], FROM, TO);
    // Wednesday 2026-02-11 local day = 08:00Z Feb 11 to 08:00Z Feb 12.
    const tonight = { start: '2026-02-11T08:00:00.000Z', end: '2026-02-12T08:00:00.000Z' };
    const inWindow = win.filterByDateWindow(out, tonight, {
      startTimeOnly: true,
      timeZone: TZ,
    });

    expect(inWindow.map((e) => e.start_time)).toEqual(['2026-02-12T03:00:00.000Z']);
  });
});

describe('DST boundary', () => {
  it('keeps the local hour across the spring-forward jump', () => {
    // Sunday 2026-03-01 19:00 PST (03:00Z Mar 2) through 2026-03-29 19:00 PDT
    // (02:00Z Mar 30): the 2026-03-08 DST jump must not shift the local hour.
    const out = win.expandEnrichments(
      [
        series({
          id: 407,
          start_time: '2026-03-02T03:00:00+00:00',
          end_time: '2026-03-02T05:00:00+00:00',
          rrule: 'FREQ=WEEKLY;BYDAY=SU',
        }),
      ],
      '2026-03-01T00:00:00.000Z',
      '2026-03-31T00:00:00.000Z'
    );

    expect(out.map((e) => e.start_time)).toEqual([
      '2026-03-02T03:00:00.000Z', // Mar 1, PST
      '2026-03-09T02:00:00.000Z', // Mar 8, PDT
      '2026-03-16T02:00:00.000Z',
      '2026-03-23T02:00:00.000Z',
      '2026-03-30T02:00:00.000Z',
    ]);
    expect(out.map((e) => win.utcToLocal(e.start_time, TZ).time)).toEqual([
      '19:00',
      '19:00',
      '19:00',
      '19:00',
      '19:00',
    ]);
  });
});
