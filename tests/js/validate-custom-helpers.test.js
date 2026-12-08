// tests/js/validate-custom-helpers.test.js — vitest migration of
// scripts/validate_custom_helpers.js (seam harness for #107: Custom range picker).
//
// WHY: dateWindowForCustom and the commitFor/syncDateParams pair are pure
// seams with no browser dependency. Expected values are hand-computed
// literals (PST, UTC-8), never the engine's own output, so these tests can
// disagree with the code.
'use strict';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadShipped } from './load-shipped.js';

loadShipped({ url: 'https://example.com/?city=davis&search=x&date=today' });

// Stub the clock to Wed 2026-02-11 (04:00 PST) for the dated custom-window
// assertions. Scoped per-test via beforeEach/afterEach so a failure or skip
// can never leak the stub into the picker-seam describes below.
const RealDate = Date;
const NOW = new RealDate('2026-02-11T12:00:00.000Z').getTime();
function stubDate() {
  global.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [NOW]));
    }
    static now() {
      return NOW;
    }
  };
}
function restoreDate() {
  global.Date = RealDate;
}
// Prefetch horizon: PST midnight Mar 1.
window.getToDate = () => '2026-03-01T08:00:00.000Z';

describe('custom window', () => {
  beforeEach(stubDate);
  afterEach(restoreDate);
  it('custom basic window', () => {
    const w = window.dateWindowForCustom('2026-02-12', '2026-02-14');
    expect([w.start, w.end, w.from, w.to, w.truncated, w.clamped]).toEqual([
      '2026-02-12T08:00:00.000Z',
      '2026-02-15T08:00:00.000Z',
      '2026-02-12',
      '2026-02-14',
      false,
      false,
    ]);
  });
  it('custom partial input ignored', () => {
    expect(window.dateWindowForCustom('2026-02-12', null)).toEqual(null);
  });
  it('custom invalid input ignored', () => {
    expect(window.dateWindowForCustom('2026-02-30', '2026-03-01')).toEqual(null);
  });
  it('custom empty input ignored', () => {
    expect(window.dateWindowForCustom(null, null)).toEqual(null);
  });
  it('custom inverted range coerces to single day', () => {
    const w = window.dateWindowForCustom('2026-02-14', '2026-02-12');
    expect([w.start, w.end, w.to]).toEqual([
      '2026-02-14T08:00:00.000Z',
      '2026-02-15T08:00:00.000Z',
      '2026-02-14',
    ]);
  });
  it('custom past start clamps to today', () => {
    const w = window.dateWindowForCustom('2026-01-01', '2026-02-20');
    expect([w.start, w.from, w.clamped]).toEqual(['2026-02-11T08:00:00.000Z', '2026-02-11', true]);
  });
  it('custom range caps at 180 days', () => {
    const prevGetToDate = window.getToDate;
    window.getToDate = () => '2027-03-01T08:00:00.000Z';
    try {
      const w = window.dateWindowForCustom('2026-02-12', '2027-02-12');
      expect([w.end, w.to]).toEqual(['2026-08-11T07:00:00.000Z', '2026-08-10']);
    } finally {
      window.getToDate = prevGetToDate;
    }
  });
  it('custom end past the horizon truncates', () => {
    const w = window.dateWindowForCustom('2026-02-12', '2026-05-12');
    expect([w.end, w.truncated]).toEqual(['2026-03-01T08:00:00.000Z', true]);
  });
  it('custom range entirely past the horizon resolves to an explicit empty window', () => {
    const w = window.dateWindowForCustom('2026-06-01', '2026-06-05');
    expect([w.start, w.end, w.from, w.to, w.empty, w.truncated]).toEqual([
      '2026-06-01T07:00:00.000Z',
      '2026-06-01T07:00:00.000Z',
      '2026-06-01',
      '2026-06-05',
      true,
      true,
    ]);
  });
  it('custom range starting exactly at the horizon resolves empty', () => {
    const w = window.dateWindowForCustom('2026-03-01', '2026-03-02');
    expect([w.start, w.end, w.empty]).toEqual([
      '2026-03-01T08:00:00.000Z',
      '2026-03-01T08:00:00.000Z',
      true,
    ]);
  });
  it('past-horizon empty range keeps a valid from/to pair that reloads empty', () => {
    const w = window.dateWindowForCustom('2026-06-01', '2026-06-05');
    const urlParams = window.commitFor(w, 'America/Los_Angeles').urlParams;
    const decoded = window.decodeDateParams(urlParams, {
      timeZone: 'America/Los_Angeles',
      horizonEnd: '2026-03-01T08:00:00.000Z',
    });
    expect([
      urlParams,
      decoded.preset,
      decoded.start,
      decoded.end,
      decoded.empty,
      decoded.from,
      decoded.to,
    ]).toEqual([
      { date: null, from: '2026-06-01', to: '2026-06-05' },
      'custom',
      '2026-06-01T07:00:00.000Z',
      '2026-06-01T07:00:00.000Z',
      true,
      '2026-06-01',
      '2026-06-05',
    ]);
  });
  it('past-horizon empty range carries the no-events-through label, not the truncation label', () => {
    const commit = window.commitFor(
      window.dateWindowForCustom('2026-06-01', '2026-06-05'),
      'America/Los_Angeles'
    );
    expect([commit.emptyLabel, commit.truncationLabel, commit.preset]).toEqual([
      'No events through 2026-02-28.',
      null,
      'custom',
    ]);
  });
  it('past-horizon empty range filters to zero rows', () => {
    const w = window.dateWindowForCustom('2026-06-01', '2026-06-05');
    const list = [{ id: 1, start_time: '2026-02-12T10:00:00.000Z' }];
    expect(window.filterByDateWindow(list, w)).toEqual([]);
  });
  it('single-day range still yields that day', () => {
    const w = window.dateWindowForCustom('2026-02-14', '2026-02-14');
    expect([w.start, w.end, w.to, w.empty]).toEqual([
      '2026-02-14T08:00:00.000Z',
      '2026-02-15T08:00:00.000Z',
      '2026-02-14',
      false,
    ]);
  });
});

describe('picker seams', () => {
  it('picker timezone is the city zone', () => {
    expect(window.customPickerTimezone()).toEqual('America/Los_Angeles');
  });
  it('picker timezone falls back to UTC for an unknown city', () => {
    window.cityFilter = 'unknown-city';
    expect(window.customPickerTimezone()).toEqual('UTC');
    window.cityFilter = 'davis';
  });
  it('today is date-only yyyy-MM-dd', () => {
    expect(/^\d{4}-\d{2}-\d{2}$/.test(window.todayDateOnly())).toEqual(true);
  });
  it('past dates disabled before today', () => {
    expect(window.customDisabledDates()).toEqual([{ before: window.todayDateOnly() }]);
  });
  it('canonical custom link carries from/to only with siblings preserved', () => {
    window.syncDateParams(
      window.commitFor({
        preset: 'custom',
        from: '2026-02-12',
        to: '2026-02-14',
        start: '2026-02-12T08:00:00.000Z',
        end: '2026-02-15T08:00:00.000Z',
      }).urlParams
    );
    const u = new URL(window.location);
    expect([
      u.searchParams.get('from'),
      u.searchParams.get('to'),
      u.searchParams.get('date'),
      u.searchParams.get('city'),
      u.searchParams.get('search'),
    ]).toEqual(['2026-02-12', '2026-02-14', null, 'davis', 'x']);
  });
});
