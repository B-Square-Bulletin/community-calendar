// tests/js/date-boot-seed.browser.spec.js — boot deep-link seeds (#105/#107,
// re-pinned for the #286 commit seam).
//
// WHY: the boot seed now applies the same commitFor patch as a tab tap, so
// these are the three URL outcomes the seed owns and nothing else tests in a
// real browser: an honored ?date= restores its tab, a retired key falls back
// to All WITHOUT rewriting the visitor's URL, and a clamped Custom start
// rewrites to the stable dates (the one case where the URL and the committed
// window disagreed).
import { test, expect } from '@playwright/test';

test('boot: honored preset key restores the pressed tab, no URL churn', async ({ page }) => {
  await page.goto('/xmlui/index.html?city=bloomington&date=thismonth');
  const tab = page.getByRole('button', { name: 'This month' });
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/date=thismonth/);
});

test('boot: retired preset key falls back to All and is NOT rewritten', async ({ page }) => {
  await page.goto('/xmlui/index.html?city=bloomington&date=month');
  await expect(page.getByRole('button', { name: 'All dates' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page).toHaveURL(/date=month/);
});

test('boot: clamped Custom start rewrites the URL to stable dates', async ({ page }) => {
  await page.goto('/xmlui/index.html?city=bloomington&from=2020-01-01&to=2020-01-05');
  await expect(page.getByRole('button', { name: 'Custom' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page).not.toHaveURL(/2020-01-01/);
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);
  await expect(page).toHaveURL(/to=\d{4}-\d{2}-\d{2}/);
});

test('boot: a range past the Horizon shows the empty label and keeps from/to', async ({ page }) => {
  // The shell prefetch Horizon is ~90 days out, so a 2099 range is always past
  // it. The label names the Horizon day, which drifts with the calendar, so the
  // shape is pinned instead. One in-window event proves the list really empties.
  const nearby = {
    id: 1,
    title: 'Nearby Event',
    start_time: new Date(Date.now() + 86400000).toISOString(),
    end_time: new Date(Date.now() + 90000000).toISOString(),
    category: 'Music / Concerts',
    source: 'Test Source',
    city: 'bloomington',
  };
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url();
    const offset = new URL(url).searchParams.get('offset');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body:
        url.includes('/deduplicated_events') && offset === '0' ? JSON.stringify([nearby]) : '[]',
    });
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  await page.goto('/xmlui/index.html?city=bloomington&from=2099-01-01&to=2099-01-05');

  await expect(page.getByText(/^No events through \d{4}-\d{2}-\d{2}\.$/)).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByText('Nearby Event', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Custom' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page).toHaveURL(/from=2099-01-01/);
  await expect(page).toHaveURL(/to=2099-01-05/);
});
