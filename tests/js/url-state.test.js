// tests/js/url-state.test.js — unit guard for the shared URL-state reader
// (#296). resolveUrlState is what boot seeds and what the popstate listener
// posts, so its city/date/control resolution is the one place boot, reload and
// Back/Forward can agree or drift.
import { describe, it, expect } from 'vitest';
import { loadShipped } from './load-shipped.js';

const CITIES = ['bloomington', 'davis'];
const NOW = '2026-06-15T12:00:00.000Z';
const HORIZON = '2026-09-15T00:00:00.000Z';
// loadShipped evaluates the shipped sources in this context, so it can only
// run once per file; each case varies opts, not the loaded globals.
const win = loadShipped({
  cities: { bloomington: { timezone: 'UTC' }, davis: { timezone: 'America/Los_Angeles' } },
  cityFilter: 'bloomington',
});

function resolve(query, overrides = {}) {
  return win.resolveUrlState(new URLSearchParams(query), {
    cities: CITIES,
    timeZone: 'UTC',
    horizonEnd: HORIZON,
    now: NOW,
    ...overrides,
  });
}

describe('resolveUrlState city', () => {
  it('leaves a missing city null on a multi-city host (picker)', () => {
    expect(resolve('date=today').city).toBe(null);
  });

  it('resolves the single-city default for a missing city', () => {
    expect(resolve('date=today', { cities: ['bloomington'] }).city).toBe('bloomington');
  });

  it('passes an explicit city through and normalizes an empty one to null', () => {
    expect(resolve('city=davis').city).toBe('davis');
    expect(resolve('city=').city).toBe(null);
  });
});

describe('resolveUrlState date commit', () => {
  it('falls back to All for a retired preset key without rewriting it', () => {
    const state = resolve('date=month');
    expect(state.dateCommit.preset).toBe('all');
    expect(state.dateCommit.rewritten).toBe(false);
    expect(state.dateCommit.urlParams).toEqual({ date: null, from: null, to: null });
  });

  it('ignores a partial pair and keeps a valid preset key', () => {
    expect(resolve('date=today&from=2026-06-01').dateCommit.preset).toBe('today');
  });

  it('ignores an inverted pair and keeps a valid preset key', () => {
    const state = resolve('date=today&from=2026-06-05&to=2026-06-01');
    expect(state.dateCommit.preset).toBe('today');
  });

  it('reports a clamped Custom pair as rewritten with its corrected dates', () => {
    const state = resolve('from=2026-01-01&to=2026-08-01');
    expect(state.dateCommit.preset).toBe('custom');
    expect(state.dateCommit.rewritten).toBe(true);
    expect(state.dateCommit.urlParams.from).toBe('2026-06-15');
    expect(state.dateCommit.urlParams.to).toBe('2026-06-29');
  });

  it('carries a plain JSON commit for a preset', () => {
    const commit = resolve('date=today').dateCommit;
    expect(commit.preset).toBe('today');
    expect(commit.start).toBe('2026-06-15T00:00:00.000Z');
    expect(commit.end).toBe('2026-06-16T00:00:00.000Z');
    expect(JSON.parse(JSON.stringify(commit))).toEqual(commit);
  });
});

describe('resolveUrlState controls', () => {
  it('defaults search/category to empty and layout/images to their list values', () => {
    const state = resolve('');
    expect(state.search).toBe('');
    expect(state.category).toBe('');
    expect(state.layoutMode).toBe('list');
    expect(state.showListImages).toBe(true);
  });

  it('reads every URL-backed control', () => {
    const state = resolve(
      'search=jazz&category=Music%20%2F%20Concerts&mode=multicol&images=preview'
    );
    expect(state.search).toBe('jazz');
    expect(state.category).toBe('Music / Concerts');
    expect(state.layoutMode).toBe('multicol');
    expect(state.showListImages).toBe(false);
  });
});
