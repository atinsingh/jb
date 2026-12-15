import { test, expect, storage, expectNoHorizontalOverflow } from '../../fixtures/test';
import { api, uniqueId } from '../../support/api';

test.use({ storageState: storage.employer });

test('employer navigation keeps three pages without administrative page notes', async ({ page }) => {
  await page.goto('/employer/dashboard');
  await expect(page.getByRole('navigation', { name: 'Employer primary' }).getByRole('link'))
    .toHaveText(['Dashboard', 'Jobs', 'Candidates', 'Bookings', 'Messages', 'Settings']);
  await expect(page.getByRole('heading', { name: 'Employer dashboard' })).toBeVisible();
  await expect(page.getByText('Muted pages', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your workspace' })).toHaveCount(0);
  await page.goto('/employer/company');
  await expect(page).toHaveURL(/\/employer\/dashboard$/);
  await page.goto('/employer/billing');
  await expect(page).toHaveURL(/\/employer\/settings$/);
});

test('jobs displays measured credits, including exhaustion and an unavailable balance', async ({ page }) => {
  let budget: object = { status: 'READY', limitCredits: 100, spentCredits: 63, remainingCredits: 37, resetAt: '2026-11-01T00:00:00.000Z' };
  await page.route('**/api/employer/applicants/resume-assessment/budget', (route) =>
    route.fulfill({ json: budget }));
  await page.route('**/api/employer/billing/plans', route => route.fulfill({ json: { currentPlan: 'free', plans: [{ key: 'free', name: 'Free' }] } }));
  await page.goto('/employer/jobs');
  const balance = page.getByRole('region', { name: 'Employer credits' });
  await expect(balance).toContainText('37 credits remaining');
  await expect(balance).toContainText('Free plan includes 100 credits per month');
  await expect(balance).toContainText('63 used');
  await expect(balance).toContainText('Nov 1, 2026');
  await expect(balance).toContainText('Candidate and employer credits are counted separately');
  await expect(balance).toContainText('100');
  await expect(balance.getByRole('link', { name: 'Upgrade plan' })).toHaveAttribute('href', '/employer/settings#plan');
  budget = { status: 'BUDGET_EXHAUSTED', limitCredits: 100, spentCredits: 100, remainingCredits: 0 };
  await balance.getByRole('button', { name: 'Refresh balance' }).click();
  await expect(balance).toContainText('0 credits remaining');
  for (const invalid of [
    { status: 'CONFIGURATION_ERROR' },
    { status: 'CONFIGURATION_ERROR', limitCredits: 100, spentCredits: 0, remainingCredits: 0 },
    { status: 'READY', limitCredits: 100, spentCredits: 62.5, remainingCredits: 37.5 },
    { status: 'READY', limitCredits: 100, spentCredits: 10, remainingCredits: 100 },
  ]) {
    budget = invalid;
    await page.reload();
    await expect(balance).toContainText('Credit balance unavailable');
    await expect(balance).not.toContainText('credits remaining');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page, 'employer jobs');
});

test('settings saves basic account details and starts a plan upgrade', async ({ page, employerUser }) => {
  const original = (await api.get<any>('/api/users/profile', employerUser.token)).user;
  await page.route('**/api/employer/billing/subscription', (route) => route.fulfill({ json: {
    subscription: { plan: 'free', status: 'canceled', stripeSubscriptionId: 'sub_old', stripeCustomerId: 'cus_existing' },
  } }));
  await page.route('**/api/employer/billing/plans', (route) => route.fulfill({ json: {
    currentPlan: 'free', billingCycle: 'monthly', plans: [
      { key: 'free', name: 'Free', current: true, selfServe: false, priceMonthly: 0, priceYearly: 0, currency: 'cad', levers: [] },
      { key: 'paid', name: 'Paid', current: false, selfServe: true, priceMonthly: 10, priceYearly: 100, currency: 'cad', levers: [['Job slots', '3']] },
    ],
  } }));
  let upgrade: object | null = null;
  await page.route('**/api/employer/billing/upgrade', (route) => {
    upgrade = route.request().postDataJSON();
    return route.fulfill({ json: { checkoutUrl: 'http://localhost:3000/employer/settings?success=true' } });
  });
  try {
    await page.goto('/employer/settings');
    await page.getByLabel('Full name', { exact: true }).fill('Employer Review');
    await page.getByLabel('Phone', { exact: true }).fill('+1 416 555 0131');
    await page.getByLabel('Location', { exact: true }).fill('Toronto');
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByRole('status')).toHaveText('Account details saved.');
    await page.reload();
    await expect(page.getByLabel('Full name', { exact: true })).toHaveValue('Employer Review');
    await expect(page.getByLabel('Phone', { exact: true })).toHaveValue('+1 416 555 0131');
    await expect(page.getByRole('heading', { name: /experience|skills|certifications/i })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Plan' })).toContainText('Current plan: Free');
    await page.getByLabel('Billing cycle').selectOption('annual');
    await page.getByRole('button', { name: 'Upgrade to Paid' }).click();
    await expect.poll(() => upgrade).toEqual({ plan: 'paid', billingCycle: 'annual' });
    await expect(page).toHaveURL(/settings\?success=true$/);
  } finally {
    await api.patch('/api/users/profile', {
      name: original.name || '', phone: original.phone || '', location: original.location || '',
    }, employerUser.token);
  }
});

test('settings publishes a concierge profile only once its checklist is complete', async ({ page }) => {
  const user = { name: 'Employer Review', email: 'employer@example.com', phone: '', location: '' };
  let saved: any = null;
  await page.route('**/api/users/profile', (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: { user } });
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { user: { ...user, conciergeProfile: saved.conciergeProfile } } });
  });
  await page.route('**/api/employer/billing/connect', (route) => route.fulfill({ json: { payoutsEnabled: true, chargesEnabled: true, detailsSubmitted: true } }));
  await page.route('**/api/employer/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));
  await page.goto('/employer/settings');
  const panel = page.getByRole('region', { name: 'Concierge profile' });
  const publish = panel.getByRole('checkbox', { name: 'Publish profile' });
  await expect(publish).toBeEnabled();
  await panel.getByLabel('Headline', { exact: true }).fill('Hiring coach for early-career tech teams');
  await panel.getByLabel(/^Bio/).fill('I help early-career teams hire well with structured interviews, clear role scopes, and honest feedback on every application.');
  await panel.getByLabel('Specialties', { exact: true }).fill('Resume reviews, Interview prep');
  await panel.getByLabel('Hourly rate (CAD)', { exact: true }).fill('75');
  await panel.getByRole('checkbox', { name: '30 min', exact: true }).check();
  await panel.getByRole('button', { name: 'Add hours on Monday' }).click();
  await expect(panel.getByLabel('Monday start', { exact: true })).toHaveValue('09:00');
  await expect(panel.getByLabel('Monday end', { exact: true })).toHaveValue('17:00');
  await expect(publish).toBeEnabled();
  await publish.check();
  await panel.getByRole('button', { name: 'Save concierge profile' }).click();
  await expect(panel.getByRole('status')).toHaveText('Concierge profile saved.');
  await expect.poll(() => saved?.conciergeProfile).toMatchObject({
    published: true, specialties: ['Resume reviews', 'Interview prep'], hourlyRate: 75,
    durations: [30],
    weeklyHours: [{ day: 1, start: '09:00', end: '17:00' }],
  });
  expect(typeof saved.conciergeProfile.hourlyRate).toBe('number');
});

test('concierge profile photo uploads, validates, and removes', async ({ page, guards }) => {
  guards.allowFailures('/api/users/profile/picture'); // the server rejects the invalid image on purpose
  guards.allowConsoleErrors(); // and the browser logs that rejected request
  const user = { name: 'Employer Review', email: 'employer@example.com', phone: '', location: '' };
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const pictureUrl = `data:image/png;base64,${pngBase64}`;
  const replacementUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let uploads = 0;
  let removals = 0;
  await page.route('**/api/users/profile', (route) => route.fulfill({ json: { user } }));
  await page.route('**/api/users/profile/picture', (route) => {
    if (route.request().method() === 'DELETE') {
      removals += 1;
      return route.fulfill({ json: { message: 'Profile picture removed', user } });
    }
    uploads += 1;
    if (uploads === 3) return route.fulfill({ status: 400, json: { message: 'Invalid image. Use a JPG, PNG, GIF, or WEBP file.' } });
    const url = uploads === 1 ? pictureUrl : replacementUrl;
    return route.fulfill({ json: { message: 'Profile picture updated', user: { ...user, picture: url }, pictureUrl: url } });
  });
  await page.route('**/api/employer/billing/connect', (route) => route.fulfill({ json: { payoutsEnabled: true, chargesEnabled: true, detailsSubmitted: true } }));
  await page.route('**/api/employer/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));
  await page.goto('/employer/settings');
  const panel = page.getByRole('region', { name: 'Concierge profile' });
  await expect(panel.getByText('ER', { exact: true })).toBeVisible();

  const upload = panel.getByLabel(/^(Upload|Replace) photo$/);
  await upload.setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(pngBase64, 'base64') });
  await expect(panel.getByRole('img', { name: 'Your profile photo' })).toHaveAttribute('src', pictureUrl);
  await expect(panel.getByText('Photo updated.', { exact: true })).toBeVisible();
  expect(uploads).toBe(1);

  await upload.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
  await expect(panel.getByText('Use a JPG, PNG, GIF, or WEBP image.', { exact: true })).toBeVisible();
  expect(uploads).toBe(1);

  await upload.setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
  await expect(panel.getByText('Photo must be 5 MB or smaller.', { exact: true })).toBeVisible();
  expect(uploads).toBe(1);

  await upload.setInputFiles({ name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) });
  await expect(panel.getByText('Choose a non-empty image file.', { exact: true })).toBeVisible();
  expect(uploads).toBe(1);

  await expect(panel.getByLabel('Replace photo', { exact: true })).toBeVisible();
  await panel.getByLabel('Replace photo', { exact: true }).setInputFiles({ name: 'avatar.gif', mimeType: 'image/gif', buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') });
  await expect(panel.getByRole('img', { name: 'Your profile photo' })).toHaveAttribute('src', replacementUrl);
  expect(uploads).toBe(2);

  await panel.getByLabel('Replace photo', { exact: true }).setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(pngBase64, 'base64') });
  await expect(panel.getByText('Invalid image. Use a JPG, PNG, GIF, or WEBP file.', { exact: true })).toBeVisible();
  await expect(panel.getByRole('img', { name: 'Your profile photo' })).toHaveAttribute('src', replacementUrl);
  expect(uploads).toBe(3);

  await panel.getByRole('button', { name: 'Remove photo' }).click();
  await expect(panel.getByText('Photo removed.', { exact: true })).toBeVisible();
  await expect(panel.getByText('ER', { exact: true })).toBeVisible();
  await expect(panel.getByRole('img', { name: 'Your profile photo' })).toHaveCount(0);
  expect(removals).toBe(1);
});

test('a profile photo that fails to load falls back to initials and can still be removed', async ({ page, guards }) => {
  guards.allowConsoleErrors(); // the photo request is aborted on purpose
  const user = { name: 'Employer Review', email: 'employer@example.com', phone: '', location: '', picture: 'https://photos.invalid/broken.png' };
  let removals = 0;
  await page.route('**/photos.invalid/**', (route) => route.abort());
  await page.route('**/api/users/profile', (route) => route.fulfill({ json: { user } }));
  await page.route('**/api/users/profile/picture', (route) => {
    removals += 1;
    return route.fulfill({ json: { message: 'Profile picture removed', user: { ...user, picture: undefined } } });
  });
  await page.route('**/api/employer/billing/connect', (route) => route.fulfill({ json: { payoutsEnabled: true, chargesEnabled: true, detailsSubmitted: true } }));
  await page.route('**/api/employer/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));
  await page.goto('/employer/settings');
  const panel = page.getByRole('region', { name: 'Concierge profile' });
  await expect(panel.getByText('ER', { exact: true })).toBeVisible();
  await expect(panel.getByRole('img', { name: 'Your profile photo' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Remove photo' }).click();
  await expect(panel.getByText('Photo removed.', { exact: true })).toBeVisible();
  expect(removals).toBe(1);
});

test('one employer can post jobs for different companies without a company profile', async ({ page, employerUser }) => {
  const jobs: string[] = [];
  const title = uniqueId('company-role');
  try {
    for (const companyName of ['North Studio', 'South Studio']) {
      const response = await api.post<any>('/api/employer/jobs', {
        title: `${title} ${companyName}`, companyName, status: 'draft',
      }, employerUser.token);
      jobs.push(response.job._id);
    }
    await page.goto('/employer/jobs');
    await expect(page.getByText('North Studio', { exact: true })).toBeVisible();
    await expect(page.getByText('South Studio', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page, 'employer jobs with company rows');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/employer/jobs/post');
    await page.getByRole('button', { name: /company details/i }).click();
    await expect(page.getByText('Choose the company for this posting. You can post for a different company each time.', { exact: true })).toBeVisible();
  } finally {
    for (const id of jobs) await api.del(`/api/employer/jobs/${id}`, employerUser.token);
  }
});

test('a booking that can be joined opens the call and shows why video is unavailable', async ({ page, guards }) => {
  guards.allowFailures('/api/billing/concierge/bookings/booking-join/call'); // the call endpoint is rejected on purpose
  guards.allowConsoleErrors(); // and the browser logs that rejected request
  const startsAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const endsAt = new Date(Date.now() + 35 * 60 * 1000).toISOString();
  await page.route('**/api/employer/billing/concierge/bookings', (route) => route.fulfill({ json: {
    owedShareCents: 0, pendingShareCents: 0, lastPayout: null,
    bookings: [{
      id: 'booking-join', minutes: 30, counterpartId: 'candidate-join', counterpartName: 'Casey Candidate',
      status: 'scheduled', startsAt, endsAt, phase: 'scheduled', canCancel: false, canReschedule: false,
      canJoin: true, canReportMissed: false, shareCents: 1000, amountCents: 1500, feeCents: 500, paidOutAt: null,
    }],
  } }));
  let callRequests = 0;
  await page.route('**/api/billing/concierge/bookings/booking-join/call', (route) => {
    if (route.request().method() === 'POST') callRequests += 1;
    return route.fulfill({ status: 503, json: { message: 'Video calls are not set up yet' } });
  });
  await page.goto('/employer/bookings');
  await page.getByRole('button', { name: 'Join call', exact: true }).click();
  const call = page.getByRole('region', { name: 'Session with Casey Candidate' });
  await expect(call.getByRole('alert')).toHaveText('Video calls are not set up yet');
  expect(callRequests).toBeGreaterThan(0); // dev StrictMode runs the join effect twice
});
