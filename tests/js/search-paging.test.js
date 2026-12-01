'use strict';
// tests/js/search-paging.test.js — search starts at the first match and pages
// through every match (ticket 11).
//
// Two seams:
//   1. The shipped pager helpers (helpers.js via the vm loader) must page a
//      search result at the search page size, with the same one-item overlap
//      the browse list uses, so Earlier/Later can reach every match.
//   2. Main.xmlui must reset the display index on a new term and must not hide
//      the Earlier/Later controls in search mode. A pure helper test cannot
//      see that markup, so those are source pins (the repo's existing shape
//      for XMLUI wiring, e.g. validate-date-tabs.test.js).
import { describe, it, expect } from 'vitest';
import { loadShipped, readShipped } from './load-shipped.js';

// loadShipped runs the shipped sources once via vm.runInThisContext; a second
// call re-declares their top-level consts, so load once and share the window.
loadShipped();
const win = global.window;

const BROWSE_SIZE = 5; // step 4: page 3 starts at index 8
const SEARCH_SIZE = 10; // window.pageSizeFor(term)

function event(id, title) {
  return {
    id,
    title,
    start_time: '2026-09-20T12:00:00Z',
    category: 'Music / Concerts',
    source: 'Test Source',
  };
}

// 30 rows, every other one matches "pin": 15 search matches.
function dataset() {
  const rows = [];
  for (let i = 0; i < 30; i++) {
    rows.push(event('event-' + i, (i % 2 === 0 ? 'Pin Event ' : 'Other Event ') + i));
  }
  return rows;
}

const MATCHES = dataset().filter((e) => e.title.includes('Pin'));

function titles(rows) {
  return rows.map((e) => e.title);
}

// Mirrors Globals.xs moreNextIndex/morePrevIndex (the XMLUI-side helpers are
// not loaded by the vm loader).
function nextIndex(index, size) {
  return index + Math.max(1, size - 1);
}

function prevIndex(index, size) {
  return Math.max(0, index - Math.max(1, size - 1));
}

describe('search paging over the shipped helpers', () => {
  const events = dataset();

  it('a term at the browse page-3 index is not the first match', () => {
    // Documents the bug shape: page 3 of the browse list starts at index 8,
    // so slicing the search results from there loses the first matches.
    let browseIndex = 0;
    for (let i = 0; i < 2; i++) browseIndex = nextIndex(browseIndex, BROWSE_SIZE);
    expect(browseIndex).toBe(8);
    expect(win.getPagedEvents(events, '', browseIndex, BROWSE_SIZE)[0].title).toBe('Pin Event 8');
    expect(win.getPagedEvents(events, 'pin', 0, SEARCH_SIZE)[0].title).toBe('Pin Event 0');
  });

  it('starts a search at the first match when the display index is reset', () => {
    // This is what Main.xmlui's onSearch now passes: displayStartIndex = 0.
    expect(titles(win.getPagedEvents(events, 'pin', 0, SEARCH_SIZE))).toEqual(
      titles(MATCHES.slice(0, SEARCH_SIZE))
    );
  });

  it('offers Later on the first search page', () => {
    expect(win.moreHasMore(events, 'pin', 0, SEARCH_SIZE)).toBe(true);
  });

  it('offers Earlier only after the first search page', () => {
    expect(win.moreHasPrev(events, 'pin', 0)).toBe(false);
    expect(win.moreHasPrev(events, 'pin', SEARCH_SIZE - 1)).toBe(true);
  });

  it('reaches every match by paging Later at the search page size', () => {
    const seen = [];
    let index = 0;
    for (let guard = 0; guard < 20; guard++) {
      const page = win.getPagedEvents(events, 'pin', index, SEARCH_SIZE);
      seen.push(...titles(page));
      if (!win.moreHasMore(events, 'pin', index, SEARCH_SIZE)) break;
      index = nextIndex(index, SEARCH_SIZE);
    }
    // One-item overlap repeats a title across pages; order is preserved.
    const unique = [...new Set(seen)];
    expect(unique).toEqual(titles(MATCHES));
    expect(seen.length).toBeGreaterThan(MATCHES.length);
  });

  it('Earlier steps back to the first search page', () => {
    const second = win.getPagedEvents(events, 'pin', SEARCH_SIZE - 1, SEARCH_SIZE);
    expect(second[0].title).toBe('Pin Event 18');
    const back = win.getPagedEvents(
      events,
      'pin',
      prevIndex(SEARCH_SIZE - 1, SEARCH_SIZE),
      SEARCH_SIZE
    );
    expect(back[0].title).toBe('Pin Event 0');
  });

  it('clearing the term returns to the first browse page', () => {
    expect(titles(win.getPagedEvents(events, '', 0, BROWSE_SIZE))).toEqual([
      'Pin Event 0',
      'Other Event 1',
      'Pin Event 2',
      'Other Event 3',
      'Pin Event 4',
    ]);
    expect(win.moreHasPrev(events, '', 0)).toBe(false);
  });
});

describe('Main.xmlui wiring for search paging', () => {
  const main = readShipped('Main.xmlui');
  const onSearch = main.match(/onSearch="([^"]*)"/)[1];
  const onClear = main.match(/onClear="([^"]*)"/)[1];
  const earlierWhen = main.match(/when="([^"]*moreHasPrev[^"]*)"/)[1];
  const laterWhen = main.match(/when="([^"]*moreHasMore[^"]*)"/)[1];

  it('resets paging when a search term is entered', () => {
    expect(onSearch).toMatch(/displayStartIndex = 0/);
    expect(onSearch).not.toMatch(/browseStartIndex/);
  });

  it('keeps the Earlier/Later controls in search mode', () => {
    expect(earlierWhen).not.toMatch(/!filterTerm/);
    expect(laterWhen).not.toMatch(/!filterTerm/);
  });

  it('still resets to the first page when the search is cleared', () => {
    expect(onClear).toMatch(/displayStartIndex = 0/);
  });
});
