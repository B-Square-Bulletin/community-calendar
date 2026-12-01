// tests/js/exclude-allowlist.browser.spec.js — ticket 13: a shared ?exclude=
// link must not be able to freeze the page or hide events on demand.
//
// WHY browser: the allowlist, the abort timeout and the boot-group join all
// live in index.html/shell.js boot code with no unit seam (the static pins are
// in exclude-allowlist.test.js). This spec boots the real index.html
// hermetically (REST intercepted) and observes the network:
//   1. a non-allowlisted host is never requested and the calendar renders;
//   2. an allowlisted host that outlives the timeout is dropped — the calendar
//      renders promptly, without waiting for it, with no exclusions;
//   3. an allowlisted valid payload applies its exclusions before or after the
//      first render, never by blocking it.
import { test, expect } from '@playwright/test';

const CITY = 'bloomington';
const ALLOWED_EXCLUDE = 'https://raw.githubusercontent.com/curator/exclusions.json';

function at(days) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

function event(id, title, source) {
  return { id, title, start_time: at(id), source };
}

async function stubRest(page, rows) {
  await page.route('**/rest/v1/**', (route) => {
    if (route.request().url().includes('/deduplicated_events')) {
      const offset = new URL(route.request().url()).searchParams.get('offset');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: offset === '0' ? JSON.stringify(rows) : '[]',
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
}

function bootUrl(excludeUrl) {
  return '/xmlui/index.html?city=' + CITY + '&exclude=' + encodeURIComponent(excludeUrl);
}

// A cross-origin route needs the CORS header a real raw.githubusercontent
// response sends, or the browser rejects the fulfilled body.
function fulfillJson(route, body) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  });
}

test('a non-allowlisted exclude host makes no request and the calendar renders', async ({
  page,
}) => {
  await stubRest(page, [event(1, 'Alpha Event', 'Visible Source')]);
  const requests = [];
  page.on('request', (req) => requests.push(req.url()));
  await page.goto(bootUrl('https://evil.example/x.json'));
  await expect(page.getByText('Alpha Event', { exact: true })).toBeVisible({ timeout: 45000 });
  expect(requests.filter((u) => u.startsWith('https://evil.example/'))).toEqual([]);
  expect(await page.evaluate(() => window.externalExclusions)).toBeNull();
});

test('a slow allowlisted source does not delay first paint and applies no exclusions', async ({
  page,
}) => {
  await stubRest(page, [event(1, 'Slow Boot Event', 'Visible Source')]);
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    // Longer than the abort timeout: boot must not wait for it.
    await new Promise((resolve) => setTimeout(resolve, 4000));
    try {
      await fulfillJson(route, { excludedSources: ['Visible Source'] });
    } catch {
      // The page already aborted the request; nothing to fulfil.
    }
  });
  await page.goto(bootUrl(ALLOWED_EXCLUDE));
  await expect(page.getByText('Slow Boot Event', { exact: true })).toBeVisible({ timeout: 45000 });
  // Boot does not await the exclusion group (pinned statically in
  // exclude-allowlist.test.js); the render succeeds while the 4 s stub is
  // still outstanding. A dropped fetch resolves null and the calendar stays
  // unfiltered.
  await expect
    .poll(() => page.evaluate(() => window.externalExclusions), { timeout: 10000 })
    .toBeNull();
});

test('an allowlisted valid payload applies its exclusions', async ({ page }) => {
  await stubRest(page, [
    event(1, 'Shown Event', 'Visible Source'),
    event(2, 'Hidden Event', 'Hidden Source'),
  ]);
  await page.route('https://raw.githubusercontent.com/**', (route) =>
    fulfillJson(route, { excludedSources: ['Hidden Source'] })
  );
  await page.goto(bootUrl(ALLOWED_EXCLUDE));
  await expect(page.getByText('Shown Event', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect(page.getByText('Hidden Event', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.externalExclusions)).toEqual({
    excludedSources: ['Hidden Source'],
    excludedCategories: [],
    excludedEvents: [],
    requireApproval: false,
    lastReviewed: null,
  });
});

test('an allowlisted malformed payload is ignored instead of breaking ingestion', async ({
  page,
}) => {
  await stubRest(page, [event(1, 'Shown Event', 'Visible Source')]);
  // A list field with the wrong shape would throw in filterExternalExclusions.
  await page.route('https://raw.githubusercontent.com/**', (route) =>
    fulfillJson(route, { excludedEvents: { not: 'a list' } })
  );
  await page.goto(bootUrl(ALLOWED_EXCLUDE));
  await expect(page.getByText('Shown Event', { exact: true })).toBeVisible({ timeout: 45000 });
  expect(await page.evaluate(() => window.externalExclusions)).toBeNull();
});

test('an allowlisted payload with non-string entries is ignored', async ({ page }) => {
  await stubRest(page, [event(1, 'Shown Event', 'Visible Source')]);
  // An object entry is coerced to a property key during ingestion and throws.
  await page.route('https://raw.githubusercontent.com/**', (route) =>
    fulfillJson(route, { excludedEvents: [{ toString: null }] })
  );
  await page.goto(bootUrl(ALLOWED_EXCLUDE));
  await expect(page.getByText('Shown Event', { exact: true })).toBeVisible({ timeout: 45000 });
  expect(await page.evaluate(() => window.externalExclusions)).toBeNull();
});
