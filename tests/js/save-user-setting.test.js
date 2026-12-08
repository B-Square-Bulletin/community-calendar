// tests/js/save-user-setting.test.js — the optimistic settings row must carry
// the city (#296). applyUrlState only trusts a cached row whose city matches
// the restored city, so a first save without a row must not be rejected on the
// next same-city Back/Forward.
'use strict';
import { describe, it, expect, beforeEach } from 'vitest';
import { loadShipped } from './load-shipped.js';

const win = loadShipped({ cityFilter: 'bloomington' });

beforeEach(() => {
  win.authSession = { access_token: 'token' };
  win.authUser = { id: 'user' };
  global.fetch = () => Promise.resolve({ ok: true });
});

describe('saveUserSetting optimistic row', () => {
  it('stamps the city when no settings row exists yet', () => {
    const rows = win.saveUserSetting({ layout_mode: 'multicol' }, null, 'https://example', 'key');

    expect(rows[0].city).toBe('bloomington');
    expect(rows[0].layout_mode).toBe('multicol');
  });

  it('stamps the current city onto an existing row that lacks one', () => {
    const rows = win.saveUserSetting(
      { layout_mode: 'multicol' },
      [{ layout_mode: 'list' }],
      'https://example',
      'key'
    );

    expect(rows[0].city).toBe('bloomington');
    expect(rows[0].layout_mode).toBe('multicol');
  });

  it('merges fields from a row that belongs to the current city', () => {
    const rows = win.saveUserSetting(
      { layout_mode: 'list' },
      [{ city: 'bloomington', layout_mode: 'multicol', image_mode: 'preview' }],
      'https://example',
      'key'
    );

    expect(rows[0]).toEqual({
      city: 'bloomington',
      layout_mode: 'list',
      image_mode: 'preview',
    });
  });

  it('does not carry another city preferences into the optimistic row', () => {
    const rows = win.saveUserSetting(
      { layout_mode: 'list' },
      [{ city: 'davis', layout_mode: 'multicol', image_mode: 'preview' }],
      'https://example',
      'key'
    );

    expect(rows[0]).toEqual({ city: 'bloomington', layout_mode: 'list' });
  });
});
