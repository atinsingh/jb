import { test, expect, storage, expectNoHorizontalOverflow, type Guards } from '../../fixtures/test';
import type { Page } from '@playwright/test';

/**
 * JOB-128: the site is usable on a 375px phone.
 *
 * The smoke layer already checks overflow on a 412px Pixel; this pins the
 * narrowest common phone and adds the half the smoke layer cannot see: that
 * every primary destination is actually reachable from the header, not hidden
 * off the edge of a swipe strip.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

async function open(page: Page, path: string, guards: Guards) {
  // Layout is this spec's job; the smoke layer owns console errors. /jobs logs a
  // third-party 404 whenever a company has no unavatar.io logo.
  if (path.startsWith('/jobs')) guards.allowConsoleErrors();
  const expectedUrl = new RegExp(`^https?://[^/?#]+${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[?#]|$)`);
  await page.goto(path, { waitUntil: 'load' });
  await expect(page, `${path} redirected away (session lost?)`).toHaveURL(expectedUrl);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await expect(page.locator('[role="status"]:has([style*="app-spin"])')).toHaveCount(0, { timeout: 30_000 });
  await expect(page, `${path} redirected away (session lost?)`).toHaveURL(expectedUrl);
}

async function expectMenuReaches(page: Page, labels: string[], navName: RegExp) {
  const menuBtn = page.getByRole('button', { name: /^menu$/i });
  const nav = page.getByRole('navigation', { name: navName });
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  await menuBtn.click();
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link').first()).toBeFocused();
  for (const label of labels) {
    await expect(nav.getByRole('link', { name: label, exact: true }), `${label} is reachable`).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Escape');
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  await expect(menuBtn).toBeFocused();
}

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const path of ['/', '/pricing', '/employers', '/jobs', '/app/login']) {
    test(`no sideways scroll on ${path}`, async ({ page, guards }) => {
      await open(page, path, guards);
      await expectNoHorizontalOverflow(page, path);
    });
  }

  test('marketing header offers sign in', async ({ page, guards }) => {
    await open(page, '/', guards);
    await expect(page.locator('header').getByRole('link', { name: 'Sign in' })).toBeInViewport({ ratio: 1 });
  });
});

test.describe('candidate', () => {
  test.use({ storageState: storage.candidate });

  for (const path of ['/app/dashboard', '/app/matches', '/app/tracker', '/app/interview', '/app/upgrade', '/app/help', '/app/preferences', '/app/settings', '/app/billing', '/app/resume', '/app/resume-library', '/app/concierge', '/app/saved']) {
    test(`no sideways scroll on ${path}`, async ({ page, guards }) => {
      await open(page, path, guards);
      await expectNoHorizontalOverflow(page, path);
    });
  }

  test('menu reaches every primary destination', async ({ page, guards }) => {
    await open(page, '/app/dashboard', guards);
    await expectMenuReaches(page, ['Dashboard', 'Jobs', 'Concierge', 'Resume', 'Library', 'Preferences', 'Settings', 'Billing'], /candidate navigation/i);
    await page.getByRole('button', { name: /^menu$/i }).click();
    await page.getByRole('navigation', { name: /candidate navigation/i }).getByRole('link', { name: 'Billing', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/billing/);
  });

  test('stacked table rows keep their column labels', async ({ page, guards }) => {
    await open(page, '/app/matches', guards);
    const cell = page.locator('[data-label="Company"]').first();
    await expect(cell).toBeVisible();
    expect(await cell.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('"Company"');
  });

  test('desktop keeps the inline nav', async ({ page, guards }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, '/app/dashboard', guards);
    await expect(page.getByRole('button', { name: /^menu$/i })).toBeHidden();
    await expect(page.getByRole('navigation', { name: /candidate navigation/i }).getByRole('link', { name: 'Billing', exact: true })).toBeVisible();
  });

  test('preference edit buttons are finger-sized', async ({ page, guards }) => {
    await open(page, '/app/preferences', guards);
    const buttons = page.getByRole('button', { name: /^(edit|recalculate)$/i });
    await expect(page.getByRole('button', { name: /^recalculate$/i })).toBeVisible();
    expect(await page.getByRole('button', { name: /^edit$/i }).count()).toBeGreaterThan(0);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box?.height ?? 0, 'touch target height').toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe('employer', () => {
  test.use({ storageState: storage.employer });

  for (const path of ['/employer/dashboard', '/employer/jobs', '/employer/jobs/post', '/employer/search', '/employer/settings', '/employer/bookings']) {
    test(`no sideways scroll on ${path}`, async ({ page, guards }) => {
      await open(page, path, guards);
      await expectNoHorizontalOverflow(page, path);
    });
  }

  test('menu reaches every primary destination', async ({ page, guards }) => {
    await open(page, '/employer/dashboard', guards);
    await expectMenuReaches(page, ['Dashboard', 'Jobs', 'Candidates', 'Bookings', 'Messages', 'Settings'], /employer primary/i);
  });
});
