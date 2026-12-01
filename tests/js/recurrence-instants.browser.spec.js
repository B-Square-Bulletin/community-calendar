// tests/js/recurrence-instants.browser.spec.js — ticket 09's rendered-time pin:
// a recurring curator pick must show the series' local time, not the fake-UTC
// wall clock (which rendered 19:00 at 11:00).
//
// Hermetic boot: REST is intercepted, the stored event list is empty, and the
// only card comes from an enrichment with a weekly RRULE.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CITY = 'bloomington';
const TOKEN = 'test-token';
const { appGlobals } = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'xmlui', 'config.json'), 'utf8')
);
const AUTH_STORAGE_KEY =
  'sb-' + new URL(appGlobals.supabaseUrl).hostname.split('.')[0] + '-auth-token';
// Monday 2026-12-07 19:00 EST in Bloomington.
const ORIGINAL_START = '2026-12-08T00:00:00+00:00';

const ENRICHMENT = {
  id: 9901,
  event_id: null,
  title: 'Weekly Jam',
  start_time: ORIGINAL_START,
  end_time: '2026-12-08T02:00:00+00:00',
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  curator_name: 'test',
  city: CITY,
};

test('a recurring pick renders at its local series time', async ({ page }) => {
  // Freeze the clock before boot: shell.js seeds the expansion window from
  // "now", so this assertion would start failing after 2026-12-07.
  await page.addInitScript(() => {
    const fixed = new Date('2026-12-01T12:00:00Z').getTime();
    const RealDate = Date;
    class FrozenDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [fixed]));
      }
      static now() {
        return fixed;
      }
    }
    window.Date = FrozenDate;
  });

  await page.route('**/rest/v1/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: route.request().url().includes('/event_enrichments')
        ? JSON.stringify([ENRICHMENT])
        : '[]',
    })
  );
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );

  await page.goto('/xmlui/index.html?city=' + CITY);

  await expect(page.getByText('Weekly Jam', { exact: true }).first()).toBeVisible({
    timeout: 45000,
  });
  // The card's date line: local Monday, 7:00 PM.
  await expect(page.getByText('Mon Dec 7, 7:00 PM', { exact: true })).toBeVisible();
});

test('the owner reads a capture-derived enrichment with their session', async ({ page }) => {
  test.setTimeout(60000);
  await page.route('**/config.local.js*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
  );
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url();
    if (url.includes('/event_enrichments')) {
      // The public request has no Authorization header and sees nothing;
      // only the owner's signed-in request may return the capture row.
      const auth = route.request().headers()['authorization'] || '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(auth.includes(TOKEN) ? [ENRICHMENT] : []),
      });
    }
    if (url.includes('/feed_tokens')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ token: 'existing-token' }]),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.addInitScript(
    ([key, token]) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          access_token: token,
          refresh_token: 'refresh',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'u1', email: 'curator@example.com', user_metadata: { user_name: 'curator' } },
        })
      );
    },
    [AUTH_STORAGE_KEY, TOKEN]
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect(page.getByText('Weekly Jam', { exact: true }).first()).toBeVisible({
    timeout: 45000,
  });
});
