'use strict';
// tests/js/apply-date-commit.test.js — behaviour pins for the write side of the
// date-commit seam (#298). The engine's patch is pinned in commit-for.test.js;
// here the shipped Globals.xs runs in the loader's vm context so the applier's
// assignments and the two entry points' engine calls are pinned by behaviour,
// not by source-text regexes.
import { describe, it, expect, beforeEach } from 'vitest';
import { loadShipped, loadGlobals } from './load-shipped.js';

const win = loadShipped();
loadGlobals();

const PST = 'America/Los_Angeles';

// A commit as window.commitFor builds it, with values distinct from the seed
// state below so a no-op applier cannot pass.
function commit(over) {
  return Object.assign(
    {
      preset: 'custom',
      start: '2026-02-12T08:00:00.000Z',
      end: '2026-02-15T08:00:00.000Z',
      customOpen: true,
      truncationLabel: 'Showing the first 60 days',
      emptyLabel: 'No events in this range',
      urlParams: { date: null, from: '2026-02-12', to: '2026-02-14' },
      rewritten: false,
    },
    over
  );
}

let synced;
beforeEach(() => {
  // Prior commit's state, so every assertion proves this commit wrote it.
  Object.assign(global, {
    datePreset: 'all',
    customOpen: false,
    dateWindowStart: 'old-start',
    dateWindowEnd: 'old-end',
    dateTruncationLabel: null,
    dateEmptyLabel: null,
    displayStartIndex: 40,
    scrollRequest: 7,
  });
  synced = [];
  win.syncDateParams = (params) => synced.push(params);
});

describe('applyDateCommit', () => {
  it('assigns every field of the patch and syncs its URL params', () => {
    const c = commit();
    global.applyDateCommit(c, false);

    expect(global.datePreset).toBe('custom');
    expect(global.dateWindowStart).toBe(c.start);
    expect(global.dateWindowEnd).toBe(c.end);
    expect(global.customOpen).toBe(true);
    expect(global.dateTruncationLabel).toBe(c.truncationLabel);
    expect(global.dateEmptyLabel).toBe(c.emptyLabel);
    expect(synced).toEqual([c.urlParams]);
  });

  it('resets paging and scrolls only when asked', () => {
    global.applyDateCommit(commit(), false);
    expect(global.displayStartIndex).toBe(0);
    expect(global.scrollRequest).toBe(7);

    global.displayStartIndex = 40;
    global.applyDateCommit(commit({ preset: 'today' }), true);
    expect(global.displayStartIndex).toBe(0);
    expect(global.scrollRequest).toBe(8);
  });
});

describe('date-commit entry points', () => {
  it('commitDatePreset commits the preset window in the picked timezone', () => {
    const calls = [];
    win.customPickerTimezone = () => PST;
    win.dateWindowForPreset = (preset) => ({ preset, start: 's', end: 'e' });
    win.commitFor = (...args) => {
      calls.push(args);
      return commit();
    };

    global.commitDatePreset('today', { scroll: false });

    expect(calls).toEqual([[{ preset: 'today', start: 's', end: 'e' }, PST]]);
    expect(global.scrollRequest).toBe(7);
  });

  it('commitCustomRange commits the exact range in the picked timezone', () => {
    const calls = [];
    win.customPickerTimezone = () => PST;
    win.dateWindowForCustom = (range) => Object.assign({ preset: 'custom' }, range);
    win.commitFor = (...args) => {
      calls.push(args);
      return commit();
    };

    global.commitCustomRange({ from: '2026-02-12', to: '2026-02-14' });

    expect(calls).toEqual([[{ preset: 'custom', from: '2026-02-12', to: '2026-02-14' }, PST]]);
    expect(global.scrollRequest).toBe(8);
  });
});
