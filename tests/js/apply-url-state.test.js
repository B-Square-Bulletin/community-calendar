// tests/js/apply-url-state.test.js — behaviour pins for the popstate applier
// (#296). The reader is pinned in url-state.test.js and the history bridge in
// url-state.browser.spec.js; here the shipped Globals.xs runs in the loader's
// vm context so applyUrlState's city order, mirrors and reset rules are pinned
// without a browser.
'use strict';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadShipped, loadGlobals } from './load-shipped.js';

const win = loadShipped({ cityFilter: 'bloomington' });
loadGlobals();

const ALL = {
  preset: 'all',
  start: null,
  end: null,
  customOpen: false,
  truncationLabel: null,
  emptyLabel: null,
  urlParams: { date: null, from: null, to: null },
  rewritten: false,
};

function state(over) {
  return Object.assign(
    {
      city: 'bloomington',
      dateCommit: ALL,
      search: '',
      category: '',
      layoutMode: 'list',
      showListImages: true,
    },
    over
  );
}

let calls;
beforeEach(() => {
  calls = [];
  Object.assign(win, {
    cityFilter: 'bloomington',
    cityName: 'Bloomington Now',
    layoutMode: 'list',
    showListImages: true,
    hasLayoutModeParam: false,
    hasImagesParam: false,
    embed: false,
    refetchEvents: () => calls.push(['refetch', win.cityFilter]),
    setCityChrome: (slug) => calls.push(['chrome', slug]),
    syncDateParams: (...args) => calls.push(['sync', args]),
  });
  Object.assign(global, {
    city: 'bloomington',
    filterTerm: '',
    searchSeed: '',
    searchSeedEpoch: 0,
    categoryFilter: '',
    layoutMode: 'list',
    showListImages: true,
    userSettingsData: null,
    urlRestoredCity: null,
    datePreset: 'all',
    customOpen: false,
    dateWindowStart: null,
    dateWindowEnd: null,
    dateTruncationLabel: null,
    dateEmptyLabel: null,
    displayStartIndex: 40,
    scrollRequest: 7,
  });
});

// The city-order test installs an accessor; remove it so later cases get the
// plain data property again.
afterEach(() => {
  delete global.city;
});

describe('applyUrlState city', () => {
  it('updates the chrome before the App city var and refetches once', () => {
    const order = [];
    let appCity = 'bloomington';
    win.setCityChrome = (slug) => {
      order.push('chrome');
      win.cityFilter = slug;
    };
    win.refetchEvents = () => order.push('refetch');
    Object.defineProperty(global, 'city', {
      configurable: true,
      get: () => appCity,
      set: (value) => {
        order.push('city');
        appCity = value;
      },
    });

    global.applyUrlState(state({ city: 'davis' }));

    expect(order).toEqual(['chrome', 'city', 'refetch']);
    expect(win.cityFilter).toBe('davis');
    expect(global.displayStartIndex).toBe(40);
  });

  it('changes nothing for an identical state', () => {
    global.applyUrlState(state());

    expect(calls).toEqual([]);
    expect(global.city).toBe('bloomington');
    expect(global.displayStartIndex).toBe(40);
  });

  it('marks the restored city so fetched settings skip the URL write', () => {
    global.applyUrlState(state({ city: 'davis' }));

    expect(global.urlRestoredCity).toBe('davis');
  });

  it('marks a same-city restoration too', () => {
    global.applyUrlState(state());

    expect(global.urlRestoredCity).toBe('bloomington');
  });
});

describe('applyUrlState controls', () => {
  it('restores mode and images without touching paging', () => {
    global.applyUrlState(state({ layoutMode: 'multicol', showListImages: false }));

    expect(win.layoutMode).toBe('multicol');
    expect(global.layoutMode).toBe('multicol');
    expect(win.showListImages).toBe(false);
    expect(global.showListImages).toBe(false);
    expect(global.displayStartIndex).toBe(40);
  });

  it('seeds the reactive search value and resets paging on a new term', () => {
    global.applyUrlState(state({ search: 'jazz', category: 'Music / Concerts' }));

    expect(global.filterTerm).toBe('jazz');
    expect(global.searchSeed).toBe('jazz');
    expect(global.categoryFilter).toBe('Music / Concerts');
    expect(global.displayStartIndex).toBe(0);
  });
});

describe('applyUrlState saved display settings', () => {
  it('falls back to saved layout and images when the URL omits them', () => {
    global.userSettingsData = [
      { city: 'bloomington', layout_mode: 'multicol', image_mode: 'preview' },
    ];

    global.applyUrlState(state());

    expect(win.layoutMode).toBe('multicol');
    expect(global.layoutMode).toBe('multicol');
    expect(win.showListImages).toBe(false);
    expect(global.showListImages).toBe(false);
  });

  it('lets the URL win when it names mode or images', () => {
    global.userSettingsData = [
      { city: 'bloomington', layout_mode: 'list', image_mode: 'everywhere' },
    ];
    win.hasLayoutModeParam = true;
    win.hasImagesParam = true;

    global.applyUrlState(state({ layoutMode: 'multicol', showListImages: false }));

    expect(win.layoutMode).toBe('multicol');
    expect(global.layoutMode).toBe('multicol');
    expect(win.showListImages).toBe(false);
    expect(global.showListImages).toBe(false);
  });

  it('ignores another city saved settings on a restoring navigation', () => {
    global.userSettingsData = [{ city: 'davis', layout_mode: 'multicol', image_mode: 'preview' }];

    global.applyUrlState(state());

    expect(win.layoutMode).toBe('list');
    expect(global.layoutMode).toBe('list');
    expect(win.showListImages).toBe(true);
    expect(global.showListImages).toBe(true);
  });

  it('ignores the saved layout in an embed, as boot does, but keeps saved images', () => {
    global.userSettingsData = [
      { city: 'bloomington', layout_mode: 'multicol', image_mode: 'preview' },
    ];
    win.embed = true;

    global.applyUrlState(state());

    expect(win.layoutMode).toBe('list');
    expect(global.layoutMode).toBe('list');
    expect(win.showListImages).toBe(false);
    expect(global.showListImages).toBe(false);
  });
});

describe('applyUrlState date', () => {
  it('applies the commit without scrolling or rewriting the URL', () => {
    const commit = Object.assign({}, ALL, {
      preset: 'today',
      start: '2026-06-15T00:00:00.000Z',
      end: '2026-06-16T00:00:00.000Z',
      urlParams: { date: 'today', from: null, to: null },
    });

    global.applyUrlState(state({ dateCommit: commit }));

    expect(global.datePreset).toBe('today');
    expect(global.dateWindowStart).toBe(commit.start);
    expect(global.dateWindowEnd).toBe(commit.end);
    expect(global.displayStartIndex).toBe(0);
    expect(global.scrollRequest).toBe(7);
    expect(calls.filter((c) => c[0] === 'sync')).toEqual([]);
  });
});
