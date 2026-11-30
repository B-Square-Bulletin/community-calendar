// tests/js/events-fetch-cap.browser.spec.js — #247: the event prefetch pages
// through the Date window instead of silently stopping at one 6,000-row page.
//
// The prefetch in shell.js orders start_time.asc and requests successive
// offset/limit pages until a short page proves the window is exhausted or a
// browser-safety ceiling is reached. These specs boot the real index.html
// hermetically (REST intercepted) and assert the user-visible contract:
//   - page 2's events reach the list (search for one that exists only there),
//     merged with no duplicate ids;
//   - an endless supply of full pages stops at the ceiling and shows the
//     visible truncation notice (no longer a console-only warning);
//   - switching city mid-fetch never merges the previous city's pages into
//     the new city's payload.
import { test, expect } from '@playwright/test';

const CITY = 'bloomington';
const PAGE_SIZE = 6000;
const CEILING = 30000;
const TRUNCATION_NOTICE =
  'Calendar truncated: not all events could be loaded, so some may be missing.';

function at(offsetMinutes) {
  return new Date(Date.now() + offsetMinutes * 60000).toISOString();
}

function event(id, title, offsetMinutes) {
  return { id, title, start_time: at(offsetMinutes), source: 'Test Source' };
}

function rows(startId, count, prefix) {
  return Array.from({ length: count }, (_, i) =>
    event(startId + i, prefix + (startId + i), startId + i)
  );
}

function offsetOf(url) {
  return Number(new URL(url).searchParams.get('offset') || '0');
}

const CEILING_OFFSETS = [0, 6000, 12000, 18000, 24000, 30000];

// Fulfils every REST call; `eventsFor(offset, url)` returns the events page, or
// `{ status, body }` for a non-200 answer.
async function stubRest(page, eventsFor) {
  const offsets = [];
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url();
    if (!url.includes('/deduplicated_events')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    const offset = offsetOf(url);
    offsets.push(offset);
    const answer = eventsFor(offset, url);
    const shaped = Array.isArray(answer) ? { status: 200, body: answer } : answer;
    return route.fulfill({
      status: shaped.status || 200,
      contentType: 'application/json',
      body: JSON.stringify(shaped.body),
    });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  return offsets;
}

async function cachedRows(page, city) {
  return page.evaluate(
    (key) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('cc-events-cache', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('payloads');
        req.onsuccess = () => {
          const db = req.result;
          const get = db.transaction('payloads', 'readonly').objectStore('payloads').get(key);
          get.onsuccess = () => resolve(get.result ? get.result.rows : null);
          get.onerror = () => reject(get.error);
        };
        req.onerror = () => reject(req.error);
      }),
    'events:' + city
  );
}

test('page 1 + page 2 merge: an event only on page 2 renders, no duplicates', async ({ page }) => {
  const offsets = await stubRest(page, (offset) => {
    if (offset === 0) return rows(1, PAGE_SIZE, 'Page One ');
    if (offset === PAGE_SIZE) {
      const pageTwo = rows(6001, 999, 'Page Two ');
      pageTwo.push(event(7000, 'UniquePageTwoMarker', 7000));
      return pageTwo;
    }
    return [];
  });

  // Search for the page-2-only event so it is the rendered page:0 slot; with
  // the old single capped fetch it could never appear.
  await page.goto('/xmlui/index.html?city=' + CITY + '&search=UniquePageTwoMarker');
  await expect(page.getByText('UniquePageTwoMarker', { exact: true })).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByText('UniquePageTwoMarker', { exact: true })).toHaveCount(1);

  const cached = await cachedRows(page, CITY);
  expect(cached).toHaveLength(PAGE_SIZE + 1000);
  expect(new Set(cached.map((row) => row.id)).size).toBe(PAGE_SIZE + 1000);
  expect(offsets).toEqual([0, PAGE_SIZE, PAGE_SIZE + 1000]);
});

test('a server cap below the requested limit still pages to the end', async ({ page }) => {
  // PostgREST max_rows can cap a limit=6000 request at 1,000 rows. A short page
  // is not proof the window ended; only an empty page is.
  const CAP = 1000;
  const offsets = await stubRest(page, (offset) =>
    offset < 3000 ? rows(offset + 1, CAP, 'Capped ') : []
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect
    .poll(() => page.evaluate(() => window.__ccEmitSig || null), { timeout: 45000 })
    .not.toBeNull();

  const cached = await cachedRows(page, CITY);
  expect(cached).toHaveLength(3000);
  expect(new Set(cached.map((row) => row.id)).size).toBe(3000);
  expect(offsets).toEqual([0, 1000, 2000, 3000]);
});

test('endless full pages stop at the ceiling and show the truncation notice', async ({ page }) => {
  const offsets = await stubRest(page, (offset) => rows(offset + 1, PAGE_SIZE, 'Endless '));

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect(page.getByText(TRUNCATION_NOTICE, { exact: true })).toBeVisible({
    timeout: 45000,
  });
  // A safety ceiling, not the normal path: paging stops at 30,000 rows, then
  // one probe row asks whether anything actually remains.
  expect(offsets).toEqual(CEILING_OFFSETS);
});

test('exactly 30,000 events is complete and shows no truncation notice', async ({ page }) => {
  const offsets = await stubRest(page, (offset) =>
    offset >= CEILING ? [] : rows(offset + 1, PAGE_SIZE, 'Full ')
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect
    .poll(() => page.evaluate(() => window.__ccEmitSig || null), { timeout: 45000 })
    .not.toBeNull();

  expect(offsets).toEqual(CEILING_OFFSETS);
  expect(await page.evaluate(() => window.eventsTruncated)).toBe(false);
  await expect(page.getByText(TRUNCATION_NOTICE, { exact: true })).toBeHidden();
});

test('a failed ceiling probe keeps the truncation notice', async ({ page }) => {
  const offsets = await stubRest(page, (offset) =>
    offset >= CEILING
      ? // A JSON error body is not proof that the window ended.
        { status: 503, body: { message: 'probe failed' } }
      : rows(offset + 1, PAGE_SIZE, 'Full ')
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect(page.getByText(TRUNCATION_NOTICE, { exact: true })).toBeVisible({
    timeout: 45000,
  });
  expect(offsets).toEqual(CEILING_OFFSETS);
});

test('a non-list probe body keeps the truncation notice', async ({ page }) => {
  const offsets = await stubRest(page, (offset) =>
    offset >= CEILING
      ? // A 200 with an object body is still not a page of events.
        { status: 200, body: { message: 'not a list' } }
      : rows(offset + 1, PAGE_SIZE, 'Full ')
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect(page.getByText(TRUNCATION_NOTICE, { exact: true })).toBeVisible({
    timeout: 45000,
  });
  expect(offsets).toEqual(CEILING_OFFSETS);
});

test('a city switch does not merge the previous city’s pages', async ({ page }) => {
  let releaseBloomingtonPageTwo;
  const bloomingtonPageTwoGate = new Promise((resolve) => {
    releaseBloomingtonPageTwo = resolve;
  });

  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url();
    if (!url.includes('/deduplicated_events')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    if (url.includes('city=eq.bloomington')) {
      const offset = offsetOf(url);
      if (offset === 0) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(rows(1, PAGE_SIZE, 'Bloom One ')),
        });
      }
      if (offset > PAGE_SIZE) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      }
      await bloomingtonPageTwoGate;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([event(9001, 'Bloom Two Only', 9001)]),
      });
    }
    if (offsetOf(url) > 0) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([event(1, 'Davis Only Event', 1)]),
    });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );

  await page.goto('/xmlui/index.html?city=' + CITY);
  await expect.poll(() => page.evaluate(() => window.cityFilter), { timeout: 45000 }).toBe(CITY);

  // Switch city while Bloomington's second page is still in flight (or still
  // to be requested), then let that page land.
  await page.evaluate(() => window.selectCity('davis'));
  await page.evaluate(() => window.refetchEvents());
  await expect(page.getByText('Davis Only Event', { exact: true })).toBeVisible({
    timeout: 45000,
  });
  releaseBloomingtonPageTwo();
  await page.waitForTimeout(1000);

  await expect(page.getByText('Bloom Two Only', { exact: true })).toHaveCount(0);
  const davis = await cachedRows(page, 'davis');
  expect(davis.map((row) => row.title)).toEqual(['Davis Only Event']);
});
