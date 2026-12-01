'use strict';
// tests/js/merge-event-pages.test.js — #247 paged prefetch.
//
// shell.js cannot be loaded in vitest (no unit seam), so the page-merge it
// depends on lives in boot-decisions.js as window.mergeEventPages. These tests
// pin the contract the shell needs: concatenate pages in request order, drop an
// id that appears twice (a shifted page boundary), and report truncation only
// when the last page was full — i.e. paging stopped before the window ended.
import { describe, it, expect } from 'vitest';
import { loadShipped, readShipped } from './load-shipped.js';

// loadShipped runs the shipped sources once via vm.runInThisContext; a second
// call re-declares their top-level consts, so load it once here.
loadShipped();
const win = global.window;

const PAGE = 6000;

function event(id) {
  return { id, title: 'Event ' + id, start_time: '2026-12-01T00:00:00Z' };
}

function page(startId, count) {
  return Array.from({ length: count }, (_, i) => event(startId + i));
}

describe('mergeEventPages', () => {
  it('merges 6000 + 1000 rows into 7000 unique events with no gaps', () => {
    const merged = win.mergeEventPages([page(1, 6000), page(6001, 1000)], PAGE);

    expect(merged.rows).toHaveLength(7000);
    expect(merged.rows.map((e) => e.id)).toEqual(Array.from({ length: 7000 }, (_, i) => i + 1));
    expect(new Set(merged.rows.map((e) => e.id)).size).toBe(7000);
    expect(merged.truncated).toBe(false);
  });

  it('keeps a complete 5,545-row page (the live Bloomington count)', () => {
    const merged = win.mergeEventPages([page(1, 5545)], PAGE);

    expect(merged.rows).toHaveLength(5545);
    expect(merged.truncated).toBe(false);
  });

  it('reports truncation when the last page is full', () => {
    const merged = win.mergeEventPages([page(1, 3), page(4, 3)], 3);

    expect(merged.truncated).toBe(true);
    expect(merged.rows).toHaveLength(6);
  });

  it('drops a row repeated across a shifted page boundary, keeping order', () => {
    const merged = win.mergeEventPages([page(1, 3), page(3, 3)], 3);

    expect(merged.rows.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('treats missing/empty pages as an empty payload', () => {
    expect(win.mergeEventPages([], PAGE)).toEqual({ rows: [], truncated: false });
    expect(win.mergeEventPages([[]], PAGE)).toEqual({ rows: [], truncated: false });
  });
});

describe('shell prefetch uses the shared merge', () => {
  it('pages with offset and calls mergeEventPages instead of a lone capped fetch', () => {
    const shell = readShipped('shell.js');

    expect(shell).toContain('window.mergeEventPages(');
    expect(shell).toContain('&offset=');
    expect(shell).toMatch(/eventsTruncated/);
  });

  it('orders pages by start_time with an id tiebreaker so tied starts cannot skip rows', () => {
    const shell = readShipped('shell.js');

    expect(shell).toContain('&order=start_time.asc,id.asc&');
  });
});
