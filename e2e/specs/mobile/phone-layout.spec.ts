import { test, expect, storage, expectNoHorizontalOverflow, type Guards } from '../../fixtures/test';
import type { Page } from '@playwright/test';
import { api, uniqueId } from '../../support/api';

const accounts = () => require(require('path').join(__dirname, '../../.auth/accounts.json'));

/** A real public job id, read from the API instead of scraping the /jobs page. */
async function publicJobId(): Promise<string> {
  const res = await api.get<{ jobs: { id: string; company?: string }[] }>('/api/public/jobs?limit=20');
  const id = res.jobs?.find((j) => j.company !== 'E2E Phone Labs')?.id;
  expect(id, 'no public job to open').toBeTruthy();
  return id!;
}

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
  // Product bugs outside this spec's scope (layout): these screens call endpoints the
  // backend does not have yet. Allow only those 404s so the layout check still runs.
  if (path === '/app/cancel') { guards.allowFailures('/api/users/subscription'); guards.allowConsoleErrors(); }
  if (path === '/app/payment-methods') { guards.allowFailures('/api/users/payment-methods'); guards.allowConsoleErrors(); }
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

  for (const path of ['/', '/pricing', '/employers', '/jobs', '/app/login', '/about', '/cookies', '/gdpr', '/privacy', '/terms', '/employers/pricing', '/unauthorized', '/app/signup', '/app/reset-password', '/app/verify-email']) {
    test(`no sideways scroll on ${path}`, async ({ page, guards }) => {
      await open(page, path, guards);
      await expectNoHorizontalOverflow(page, path);
    });
  }

  test('marketing header offers sign in', async ({ page, guards }) => {
    await open(page, '/', guards);
    await expect(page.locator('header').getByRole('link', { name: 'Sign in' })).toBeInViewport({ ratio: 1 });
  });

  test('no sideways scroll on a public job page', async ({ page, guards }) => {
    const path = `/jobs/${await publicJobId()}`;
    await open(page, path, guards);
    await expect(page.locator('h1').first()).toBeVisible();
    await expectNoHorizontalOverflow(page, path);
  });
});

test.describe('candidate', () => {
  test.use({ storageState: storage.candidate });

  for (const path of ['/app/dashboard', '/app/matches', '/app/tracker', '/app/interview', '/app/upgrade', '/app/help', '/app/preferences', '/app/settings', '/app/billing', '/app/resume', '/app/resume-library', '/app/concierge', '/app/saved', '/app/application', '/app/apply', '/app/auto-apply', '/app/cancel', '/app/company', '/app/cover-letter', '/app/job-profiles', '/app/live-interview', '/app/messages', '/app/mock-interview', '/app/notifications', '/app/offers', '/app/onboarding', '/app/payment-methods', '/app/security', '/app/states', '/app/subscription', '/app/support']) {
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

  test('job profile rows fit a phone', async ({ page, guards }) => {
    const creds = accounts();
    const name = `Phone profile ${uniqueId('jp')}`;
    const created = await api.post<any>('/api/job-profiles', { profileName: name, role: 'Staff Backend Engineer', level: 'senior' }, creds.candidate.token);
    const profileId = created?.profile?._id || created?.profile?.id || created?._id || created?.id;
    expect(profileId, 'created job profile id').toBeTruthy();
    try {
      await open(page, '/app/job-profiles', guards);
      const row = page.locator('.jp-row', { hasText: name });
      await expect(row).toBeVisible();
      await expectNoHorizontalOverflow(page, '/app/job-profiles with a profile');
      const width = page.viewportSize()!.width;
      const buttons = await row.getByRole('button').all();
      expect(buttons.length, 'job profile row action buttons').toBeGreaterThan(0);
      for (const b of buttons) {
        const box = (await b.boundingBox())!;
        expect(box.x, 'button starts on screen').toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, 'button ends on screen').toBeLessThanOrEqual(width);
      }
    } finally {
      if (profileId) await api.del(`/api/job-profiles/${profileId}`, creds.candidate.token).catch(() => {});
    }
  });

  test('job detail keeps a readable main column', async ({ page, guards }) => {
    // A fixed 312px right rail squeezes the main column to nothing while a clipping parent hides the overflow.
    // The match score needs an active job profile; the page falls back gracefully without one.
    guards.allowFailures('/api/matching/calculate/');
    // The browser also logs that one 400 to the console; allow exactly that message from that endpoint.
    guards.allowConsoleErrors(/^Failed to load resource: the server responded with a status of 400 \((?:Bad Request)?\) @ \S+\/api\/matching\/calculate\//);
    const id = await publicJobId();
    await open(page, `/app/job?id=${id}`, guards);
    const title = page.locator('main h1').first();
    await expect(title).toBeVisible();
    await expectNoHorizontalOverflow(page, '/app/job');
    const box = await title.boundingBox();
    expect(box?.width ?? 0, 'job title column width').toBeGreaterThanOrEqual(280);
    await expect(title).toBeInViewport();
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

  test("a posted job's applicants page fits a phone", async ({ page, guards }) => {
    const creds = accounts();
    const title = `Phone layout role ${uniqueId('job')}`;
    const res = await api.post<{ job: { _id?: string; id?: string } }>(
      '/api/employer/jobs',
      {
        title,
        companyName: 'E2E Phone Labs',
        type: 'Full-time',
        location: 'Toronto, Ontario, Canada',
        isRemote: false,
        description: 'Backend engineer building payment services with Node.js and TypeScript.',
        requirements: ['5+ years backend'],
        skills: ['TypeScript', 'Node.js'],
        status: 'active',
        visibility: 'public',
      },
      creds.employer.token,
    );
    const id = res.job._id || res.job.id;
    expect(id).toBeTruthy();
    try {
      const path = `/employer/jobs/${id}/applications`;
      await open(page, path, guards);
      // Wait for this job's own heading so the layout is measured on real content and
      // the page's fetch has finished before the job is deleted.
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expectNoHorizontalOverflow(page, path);
    } finally {
      await api.del(`/api/employer/jobs/${id}`, creds.employer.token).catch(() => {});
    }
  });
});
