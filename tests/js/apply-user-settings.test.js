// tests/js/apply-user-settings.test.js — fetched display settings must paint
// without rewriting a history-restored URL (#296 review finding).
'use strict';
import { describe, it, expect, beforeEach } from 'vitest';
import { loadShipped, loadGlobals } from './load-shipped.js';

const win = loadShipped({ cityFilter: 'bloomington' });
loadGlobals();

let calls;
beforeEach(() => {
  calls = [];
  Object.assign(win, {
    embed: false,
    hasLayoutModeParam: false,
    hasImagesParam: false,
    setLayoutMode: (val, writeUrl) => calls.push(['layout', val, writeUrl]),
    setShowListImages: (val, writeUrl) => calls.push(['images', val, writeUrl]),
  });
  Object.assign(global, {
    city: 'bloomington',
    layoutMode: 'list',
    showListImages: true,
    oneClickPick: false,
    userSettingsData: null,
    urlRestoredCity: null,
  });
});

const ROW = {
  city: 'bloomington',
  layout_mode: 'multicol',
  image_mode: 'preview',
  one_click_pick: 1,
};

describe('applyUserSettings', () => {
  it('writes the URL at boot, when no restoration has happened', () => {
    global.applyUserSettings([ROW]);

    expect(calls).toEqual([
      ['layout', 'multicol', true],
      ['images', 'preview', true],
    ]);
    expect(global.layoutMode).toBe('multicol');
    expect(global.showListImages).toBe(false);
    expect(global.oneClickPick).toBe(true);
  });

  it('skips the URL write after a restore, city-changing or not', () => {
    global.urlRestoredCity = 'bloomington';

    global.applyUserSettings([ROW]);

    expect(calls).toEqual([
      ['layout', 'multicol', false],
      ['images', 'preview', false],
    ]);
    expect(global.layoutMode).toBe('multicol');
    expect(global.showListImages).toBe(false);
  });

  it('ignores a stale row from another city', () => {
    global.applyUserSettings([Object.assign({}, ROW, { city: 'davis' })]);

    expect(calls).toEqual([]);
    expect(global.userSettingsData).toBe(null);
    expect(global.layoutMode).toBe('list');
  });

  it('keeps a URL-named mode or images even after a restore', () => {
    global.urlRestoredCity = 'bloomington';
    win.hasLayoutModeParam = true;
    win.hasImagesParam = true;

    global.applyUserSettings([ROW]);

    expect(calls).toEqual([]);
    expect(global.layoutMode).toBe('list');
    expect(global.showListImages).toBe(true);
    expect(global.oneClickPick).toBe(true);
  });
});
