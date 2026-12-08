// tests/js/url-state.browser.spec.js — Playwright guard for #296: Back/Forward
// must re-apply the URL, not just move the address bar.
//
// WHY: the query string was read once at boot, so the six URL-backed keys
// (city, date, search, category, mode, images) disagreed with the rendered
// calendar after a history navigation. The app only pushes history for a city
// selection, so each test builds the history entries it needs with
// pushState + reload, then asserts URL and rendered state agree after Back and
// after Forward. REST is intercepted, so no live data or network race.
import { test, expect } from '@playwright/test';

const CITIES = {
  bloomington: { timezone: 'America/Indiana/Indianapolis' },
  davis: { timezone: 'America/Los_Angeles' },
};

function at(offsetDays) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString();
}

function event(id, title, extra = {}) {
  return {
    id,
    title,
    start_time: at(1),
    end_time: at(1),
    category: 'Music / Concerts',
    source: 'Test Source',
    city: 'bloomington',
    ...extra,
  };
}

async function routeApp(page, eventsForCity) {
  await page.route(/\/cities\.json/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(CITIES),
    })
  );
  await page.route('**/rest/v1/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/deduplicated_events')) {
      const city = (url.searchParams.get('city') || '').replace(/^eq\./, '');
      const offset = url.searchParams.get('offset');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: offset === '0' ? JSON.stringify(eventsForCity(city)) : '[]',
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
}

test('city and date survive Back and Forward', async ({ page }) => {
  await routeApp(page, (city) =>
    city === 'davis'
      ? [event('davis-event', 'Davis Event', { city: 'davis', start_time: at(0), end_time: at(0) })]
      : [event('bloomington-event', 'Bloomington Event', { start_time: at(0), end_time: at(0) })]
  );

  await page.goto('/xmlui/index.html?city=bloomington&date=thismonth');
  await expect(page.getByText('Bloomington Event', { exact: true })).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByRole('button', { name: 'This month' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );

  // A city push is the only history entry the app itself creates.
  await page.evaluate(() => history.pushState({}, '', '?city=davis&date=thismonth'));
  await page.reload();
  await expect(page.getByText('Davis Event', { exact: true })).toBeVisible({ timeout: 45000 });

  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Bloomington Now' })).toBeVisible();
  await expect(page.getByText('Bloomington Event', { exact: true })).toBeVisible();
  await expect(page.getByText('Davis Event', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'This month' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page).toHaveURL(/city=bloomington/);
  await expect(page).toHaveURL(/date=thismonth/);

  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Davis Now' })).toBeVisible();
  await expect(page.getByText('Davis Event', { exact: true })).toBeVisible();
  await expect(page.getByText('Bloomington Event', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'This month' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page).toHaveURL(/city=davis/);
});

test('search and category survive Back and Forward', async ({ page }) => {
  const rows = [
    event('jazz', 'Jazz Night', { category: 'Music / Concerts' }),
    event('blues', 'Blues Night', { category: 'Comedy / Improv' }),
  ];
  await routeApp(page, () => rows);

  await page.goto(
    '/xmlui/index.html?city=bloomington&search=jazz&category=' +
      encodeURIComponent('Music / Concerts')
  );
  await expect(page.getByText('Jazz Night', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect(page.getByText('Blues Night', { exact: true })).toBeHidden();

  await page.evaluate(() => {
    history.pushState({}, '', '?city=bloomington&search=blues&category=Comedy%20%2F%20Improv');
  });
  await page.reload();
  await expect(page.getByText('Blues Night', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect(page.getByPlaceholder('Search events...')).toHaveValue('blues');

  await page.goBack();
  await expect(page.getByText('Jazz Night', { exact: true })).toBeVisible();
  await expect(page.getByText('Blues Night', { exact: true })).toBeHidden();
  await expect(page.getByPlaceholder('Search events...')).toHaveValue('jazz');
  await expect(page.getByLabel('Event category')).toContainText('Music / Concerts');
  await expect(page).toHaveURL(/search=jazz/);
  await expect(page).toHaveURL(/category=Music(%20|\+)%2F(%20|\+)Concerts/);

  await page.goForward();
  await expect(page.getByText('Blues Night', { exact: true })).toBeVisible();
  await expect(page.getByText('Jazz Night', { exact: true })).toBeHidden();
  await expect(page.getByPlaceholder('Search events...')).toHaveValue('blues');
  await expect(page.getByLabel('Event category')).toContainText('Comedy / Improv');
  await expect(page).toHaveURL(/search=blues/);
});

test('clearing search in place still repaints the box on Back', async ({ page }) => {
  await routeApp(page, () => [event('jazz', 'Jazz Night')]);
  const box = page.getByPlaceholder('Search events...');

  await page.goto('/xmlui/index.html?city=bloomington&search=jazz');
  await expect(box).toHaveValue('jazz', { timeout: 45000 });

  await page.evaluate(() => history.pushState({}, '', '?city=bloomington&search=jazz'));
  await page.reload();
  await expect(box).toHaveValue('jazz', { timeout: 45000 });

  // Clear in place: filterTerm becomes empty while the URL loses ?search=.
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(box).toHaveValue('');
  await expect(page).not.toHaveURL(/search=/);

  await page.goBack();
  await expect(box).toHaveValue('jazz');
  await expect(page).toHaveURL(/search=jazz/);
});

test('a pending search write cannot overwrite the restored URL', async ({ page }) => {
  await routeApp(page, () => [event('jazz', 'Jazz Night')]);
  const box = page.getByPlaceholder('Search events...');

  await page.goto('/xmlui/index.html?city=bloomington&search=jazz');
  await expect(box).toHaveValue('jazz', { timeout: 45000 });
  await page.evaluate(() => history.pushState({}, '', '?city=bloomington&search=jazz'));
  await page.reload();
  await expect(box).toHaveValue('jazz', { timeout: 45000 });

  // The 250 ms box debounce has emitted; the 500 ms URL write is pending.
  await box.fill('blues');
  await page.waitForTimeout(300);
  await page.goBack();
  await page.waitForTimeout(700);
  await expect(box).toHaveValue('jazz');
  await expect(page).toHaveURL(/search=jazz/);

  // A keystroke still inside the box debounce must also die on Back.
  await page.goForward();
  await expect(box).toHaveValue('jazz');
  await box.fill('blues');
  await page.goBack();
  await page.waitForTimeout(900);
  await expect(box).toHaveValue('jazz');
  await expect(page).toHaveURL(/search=jazz/);
});

test('mode and images survive Back and Forward', async ({ page }) => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  await page.route('**/cc-test.gif', (route) =>
    route.fulfill({ status: 200, contentType: 'image/gif', body: gif })
  );
  const rows = [
    event('one', 'Event One', { image_url: 'https://img.test/cc-test.gif' }),
    event('two', 'Event Two', { image_url: 'https://img.test/cc-test.gif' }),
  ];
  await routeApp(page, () => rows);
  const images = page.locator('img[src*="cc-test.gif"]');

  await page.goto('/xmlui/index.html?city=bloomington&mode=multicol&images=preview');
  await expect(page.getByText('Event One', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect(images).toHaveCount(0);
  const multiOne = await page.getByText('Event One', { exact: true }).boundingBox();
  const multiTwo = await page.getByText('Event Two', { exact: true }).boundingBox();
  expect(Math.abs(multiOne.x - multiTwo.x)).toBeGreaterThan(100);

  await page.evaluate(() => history.pushState({}, '', '?city=bloomington'));
  await page.reload();
  await expect(page.getByText('Event One', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect(images).toHaveCount(2);
  const listOne = await page.getByText('Event One', { exact: true }).boundingBox();
  const listTwo = await page.getByText('Event Two', { exact: true }).boundingBox();
  expect(Math.abs(listOne.x - listTwo.x)).toBeLessThan(2);

  // The open Display Settings radios must agree with the restored state, not
  // only the rendered list.
  await page.getByRole('button', { name: 'Display settings' }).click();
  await expect(page.getByRole('radio', { name: 'Single column' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Everywhere' })).toBeChecked();

  await page.goBack();
  await expect(page).toHaveURL(/mode=multicol/);
  await expect(page).toHaveURL(/images=preview/);
  await expect(images).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Multi column' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Only in previews' })).toBeChecked();
  const backOne = await page.getByText('Event One', { exact: true }).boundingBox();
  const backTwo = await page.getByText('Event Two', { exact: true }).boundingBox();
  expect(Math.abs(backOne.x - backTwo.x)).toBeGreaterThan(100);

  await page.goForward();
  await expect(page).not.toHaveURL(/mode=/);
  await expect(page).not.toHaveURL(/images=/);
  await expect(images).toHaveCount(2);
  await expect(page.getByRole('radio', { name: 'Single column' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Everywhere' })).toBeChecked();
  const forwardOne = await page.getByText('Event One', { exact: true }).boundingBox();
  const forwardTwo = await page.getByText('Event Two', { exact: true }).boundingBox();
  expect(Math.abs(forwardOne.x - forwardTwo.x)).toBeLessThan(2);
});

test('a popstate to the root entry clears to the picker on a multi-city host', async ({ page }) => {
  await routeApp(page, () => [event('one', 'Event One')]);

  await page.goto('/xmlui/index.html?date=thismonth');
  await expect(page.getByRole('button', { name: 'Davis Now' })).toBeVisible({ timeout: 45000 });

  await page.getByRole('button', { name: 'Davis Now' }).click();
  await expect(page).toHaveURL(/city=davis/);
  await expect(page.getByRole('heading', { name: 'Davis Now' })).toBeVisible();

  await page.goBack();
  await expect(page.getByRole('button', { name: 'Davis Now' })).toBeVisible();
  await expect(page).not.toHaveURL(/city=/);

  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Davis Now' })).toBeVisible();
  await expect(page).toHaveURL(/city=davis/);
});

test('canonicalization keeps a retired date key beside a clamped pair', async ({ page }) => {
  await routeApp(page, () => []);

  await page.goto('/xmlui/index.html?city=bloomington&date=month&from=2020-01-01&to=2020-01-05');
  await expect(page.getByRole('button', { name: 'Custom' })).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 45000 }
  );
  await expect(page).toHaveURL(/date=month/);
  await expect(page).not.toHaveURL(/from=2020-01-01/);
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);
});
