// tests/js/search-paging.browser.spec.js — Playwright integration guard for
// ticket 11: searching from a later browse page starts at the first match, and
// the Earlier/Later controls page the search results at the search page size.
//
// SYMPTOM: onSearch copied the browse page index into displayStartIndex, so a
// search made from browse page 3 sliced the (much smaller) search result at
// that index — the first matches disappeared and, because both pager `when`
// bindings excluded a term, no control could bring them back.
//
// Boots the real index.html hermetically (REST intercepted, no live data) with
// 60 rows at ?cards=10: browse page 3 starts at index 18, 15 rows match
// "Pin Event" at indices 0, 4, … 56.
import { test, expect } from '@playwright/test';

const CITY = 'bloomington';
const BROWSE_COUNT = 60;

function at(offsetDays) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString();
}

function event(id, index) {
  return {
    id,
    title: (index % 4 === 0 ? 'Pin Event ' : 'Other Event ') + index,
    start_time: at(1),
    end_time: at(1),
    category: 'Music / Concerts',
    source: 'Test Source',
    city: CITY,
  };
}

// 60 rows, 15 matches at indices 0, 4, 8, … 56.
function dataset() {
  const rows = [];
  for (let i = 0; i < BROWSE_COUNT; i++) rows.push(event('event-' + i, i));
  return rows;
}

async function boot(page, query) {
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url();
    const offset = new URL(url).searchParams.get('offset');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body:
        url.includes('/deduplicated_events') && offset === '0' ? JSON.stringify(dataset()) : '[]',
    });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.goto('/xmlui/index.html?' + query);
}

test('search from browse page 3 shows the first match and pages the results', async ({ page }) => {
  await boot(page, 'city=' + CITY + '&cards=10');
  await expect(page.getByText('Pin Event 0', { exact: true })).toBeVisible({ timeout: 45000 });

  // Browse to page 3 (step 9 at size 10): rows 18..27.
  const later = page.getByRole('button', { name: 'Later', exact: true });
  await later.click();
  await expect(page.getByText('Other Event 9', { exact: true })).toBeVisible();
  await later.click();
  await expect(page.getByText('Other Event 27', { exact: true })).toBeVisible();

  // Search: the first match must appear even though browse was at index 18.
  await page.getByPlaceholder('Search events...').fill('Pin Event');
  await expect(page.getByText('Pin Event 0', { exact: true })).toBeVisible();

  // Later pages the search results at size 10 (step 9): filtered row 9 is the
  // match at event index 36.
  await later.click();
  await expect(page.getByText('Pin Event 36', { exact: true })).toBeVisible();
  await expect(page.getByText('Pin Event 0', { exact: true })).toBeHidden();

  // Earlier returns to the first search page.
  await page.getByRole('button', { name: 'Earlier', exact: true }).click();
  await expect(page.getByText('Pin Event 0', { exact: true })).toBeVisible();

  // Clearing the term returns to the first browse page.
  await page.getByPlaceholder('Search events...').fill('');
  await expect(page.getByText('Other Event 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Other Event 19', { exact: true })).toBeHidden();
});
