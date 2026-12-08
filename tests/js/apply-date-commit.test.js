// tests/js/apply-date-commit.test.js — behaviour pins for the write side of the
// date-commit seam (#298). The engine's patch is pinned in commit-for.test.js.
// Here the shipped Globals.xs runs in the loader's vm context, so the applier's
// assignments and the two entry points' engine calls are pinned by behaviour as
// well as by the source-text regexes in validate-date-tabs.test.js.
'use strict';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadShipped, loadGlobals } from './load-shipped.js';

const win = loadShipped();
loadGlobals();

// The real engine is installed by loadShipped(); tests replace it per case and
// teardown puts these back.
const engine = {
  commitFor: win.commitFor,
  customPickerTimezone: win.customPickerTimezone,
  dateWindowForPreset: win.dateWindowForPreset,
  dateWindowForCustom: win.dateWindowForCustom,
};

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
  win.syncDateParams = (...args) => synced.push(args);
});

// Stubs set per test must not leak into the next one.
afterEach(() => {
  Object.assign(win, engine);
});

describe('applyDateCommit', () => {
  it('assigns every field of the patch and syncs its URL params', () => {
    const patch = commit();
    global.applyDateCommit(patch, false);

    expect(global.datePreset).toBe('custom');
    expect(global.dateWindowStart).toBe(patch.start);
    expect(global.dateWindowEnd).toBe(patch.end);
    expect(global.customOpen).toBe(true);
    expect(global.dateTruncationLabel).toBe(patch.truncationLabel);
    expect(global.dateEmptyLabel).toBe(patch.emptyLabel);
    expect(synced).toEqual([[patch.urlParams]]);
  });

  it('resets paging and scrolls only when asked', () => {
    global.applyDateCommit(commit(), false);
    expect(global.displayStartIndex).toBe(0);
    expect(global.scrollRequest).toBe(7);

    global.displayStartIndex = 40;
    global.applyDateCommit(commit({ preset: 'today', customOpen: false }), true);
    expect(global.displayStartIndex).toBe(0);
    expect(global.scrollRequest).toBe(8);
    expect(global.customOpen).toBe(false);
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

    // The tabs call this with no opts at all, and that must scroll.
    global.commitDatePreset('today');
    expect(global.scrollRequest).toBe(8);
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

  it('commitCustomRange ignores a malformed range without committing', () => {
    win.dateWindowForCustom = () => null;
    win.commitFor = () => {
      throw new Error('a malformed range must not reach commitFor');
    };

    global.commitCustomRange({ from: '2026-02-12' });

    expect(global.datePreset).toBe('all');
    expect(global.dateWindowStart).toBe('old-start');
    expect(global.displayStartIndex).toBe(40);
    expect(global.scrollRequest).toBe(7);
    expect(synced).toEqual([]);
  });
});

describe('teardown', () => {
  it('restores the shipped engine after stubbed tests', () => {
    expect(win.commitFor).toBe(engine.commitFor);
    expect(win.customPickerTimezone).toBe(engine.customPickerTimezone);
    expect(win.dateWindowForPreset).toBe(engine.dateWindowForPreset);
    expect(win.dateWindowForCustom).toBe(engine.dateWindowForCustom);
  });
});
