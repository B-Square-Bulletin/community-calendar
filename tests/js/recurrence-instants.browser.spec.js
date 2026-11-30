// tests/js/recurrence-instants.browser.spec.js — ticket 09's rendered-time pin:
// a recurring curator pick must show the series' local time, not the fake-UTC
// wall clock (which rendered 19:00 at 11:00).
//
// Hermetic boot: REST is intercepted, the stored event list is empty, and the
// only card comes from an enrichment with a weekly RRULE.
import { test, expect } from '@playwright/test';

const CITY = 'bloomington';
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
