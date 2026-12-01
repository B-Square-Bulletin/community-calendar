// tests/js/dashboard-tile.browser.spec.js — Playwright guard for ticket 12.
//
// WHY: a dashboard tile's category/search used to filter the first 200 rows of
// the Date window in the browser. A rare category or a later search term was
// therefore reported as "No events found". This spec boots the dashboard with a
// REST stub that honours `category=` and `or=` like PostgREST does, and puts
// every rare/term match after the first 200 unfiltered rows.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';

const CITY = 'bloomington';
const TOKEN = 'test-token';
const RARE_CATEGORY = 'Rare / Category';
const POPULAR_CATEGORY = 'Popular / Category';
const EMPTY_CATEGORY = 'Nowhere / Category';
const LATER_TERM = 'zebracorn';

// shell.js derives the key from the configured project URL (#248).
const { appGlobals } = JSON.parse(
  readFileSync(path.join(__dirname, '..', '..', 'xmlui', 'config.json'), 'utf8')
);
const AUTH_STORAGE_KEY =
  'sb-' + new URL(appGlobals.supabaseUrl).hostname.split('.')[0] + '-auth-token';

function at(offsetDays) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString();
}

// 240 rows ordered by start_time. The first 200 are all Popular; every Rare and
// Zebracorn match lands after them, so a client-side filter over one 200-row
// page can never find them.
function dataset() {
  const rows = [];
  for (let i = 0; i < 240; i++) {
    let category = 'Misc / Category';
    let title = 'Misc Event ' + i;
    let description = 'Misc description';
    if (i < 200) {
      category = POPULAR_CATEGORY;
      title = 'Popular Event ' + i;
    } else if (i === 205) {
      category = RARE_CATEGORY;
      title = 'Rare Event';
    } else if (i === 210) {
      category = RARE_CATEGORY;
      title = 'Second Rare Event';
    } else if (i === 215) {
      title = 'Zebracorn Gathering';
    } else if (i === 218) {
      title = 'Zebracorn Meetup';
      description = 'Talk about zebracorn sightings';
    }
    rows.push({
      id: 'event-' + i,
      title,
      description,
      start_time: at(i + 1),
      end_time: at(i + 1),
      location: 'Test Hall',
      category,
      source: 'Test Source',
      city: CITY,
      all_day: false,
    });
  }
  return rows;
}

const DASHBOARD = {
  tiles: [
    { i: 'rare', city: CITY, category: RARE_CATEGORY, search: '' },
    { i: 'term', city: CITY, category: '', search: LATER_TERM },
    { i: 'popular', city: CITY, category: POPULAR_CATEGORY, search: '' },
    { i: 'empty', city: CITY, category: EMPTY_CATEGORY, search: '' },
  ],
  gridLayout: [
    { i: 'rare', x: 0, y: 0, w: 6, h: 4 },
    { i: 'term', x: 6, y: 0, w: 6, h: 4 },
    { i: 'popular', x: 0, y: 4, w: 6, h: 4 },
    { i: 'empty', x: 6, y: 4, w: 6, h: 4 },
  ],
};

// Mirrors the PostgREST predicates tileFilterParams sends: category=eq.<c>,
// or=(title.ilike.*term*,description.ilike.*term*,location.ilike.*term*), and
// limit. Applied before the limit, like the server does.
function respondToEvents(query) {
  const params = query.searchParams;
  const city = (params.get('city') || '').replace(/^eq\./, '');
  const category = params.get('category');
  const wanted = category ? category.replace(/^eq\./, '') : null;
  const or = params.get('or') || '';
  const termMatch = or.match(/ilike\.\*(.+?)\*/);
  const term = termMatch ? termMatch[1].toLowerCase() : null;
  const limit = parseInt(params.get('limit') || '0', 10) || Infinity;
  const offset = parseInt(params.get('offset') || '0', 10) || 0;

  return dataset()
    .filter((row) => !city || row.city === city)
    .filter((row) => !wanted || row.category === wanted)
    .filter(
      (row) =>
        !term ||
        [row.title, row.description, row.location].some((v) =>
          (v || '').toLowerCase().includes(term)
        )
    )
    .slice(offset, offset + limit);
}

async function boot(page) {
  await page.route('**/config.local.js*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
  );
  await page.route('**/rest/v1/**', (route) => {
    const url = new URL(route.request().url());
    let body = '[]';
    if (url.pathname.endsWith('/deduplicated_events')) {
      body = JSON.stringify(respondToEvents(url));
    } else if (url.pathname.endsWith('/user_settings')) {
      body =
        url.searchParams.get('city') === 'eq._dashboard'
          ? JSON.stringify([{ dashboard: DASHBOARD }])
          : '[]';
    } else if (url.pathname.endsWith('/feed_tokens')) {
      body = JSON.stringify([{ token: 'existing-token' }]);
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body });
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
  const tileRequests = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/deduplicated_events')) tileRequests.push(new URL(url));
  });
  await page.goto('/xmlui/index.html?city=' + CITY + '&mode=dashboard');
  await expect(page.getByText('Popular Event 0', { exact: true })).toBeVisible({ timeout: 45000 });
  return tileRequests;
}

test('a rare category is found past the first page', async ({ page }) => {
  const tileRequests = await boot(page);

  await expect(page.getByText('Rare Event', { exact: true })).toBeVisible();
  await expect(page.getByText('Second Rare Event', { exact: true })).toBeVisible();

  // The tile asked the server for the category, not just the first page.
  expect(tileRequests.some((u) => u.searchParams.get('category') === 'eq.' + RARE_CATEGORY)).toBe(
    true
  );
});

test('a search term that appears later in the window is found', async ({ page }) => {
  const tileRequests = await boot(page);

  await expect(page.getByText('Zebracorn Gathering', { exact: true })).toBeVisible();
  await expect(page.getByText('Zebracorn Meetup', { exact: true })).toBeVisible();

  expect(
    tileRequests.some((u) =>
      (u.searchParams.get('or') || '').includes('title.ilike.*' + LATER_TERM + '*')
    )
  ).toBe(true);
});

test('a tile with more matches than it displays says it shows a subset', async ({ page }) => {
  const tileRequests = await boot(page);

  // 200 matches, 50 displayed: the notice says so instead of hiding the rest.
  await expect(page.getByText('Popular Event 0', { exact: true })).toBeVisible();
  await expect(page.getByText('Showing a subset of matches')).toBeVisible();
  await expect(page.getByText('Showing a subset of matches')).toHaveCount(1);

  // The request asked for display page + 1, which is what proves a subset.
  expect(
    tileRequests.some(
      (u) =>
        u.searchParams.get('category') === 'eq.' + POPULAR_CATEGORY &&
        u.searchParams.get('limit') === '51'
    )
  ).toBe(true);
});

test('an empty result is genuinely empty', async ({ page }) => {
  await boot(page);

  // Only the tile with no matches reports empty; the others found rows.
  await expect(page.getByText('No events found')).toBeVisible();
  await expect(page.getByText('No events found')).toHaveCount(1);
});
