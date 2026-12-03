import { expect, test, storage } from '../../fixtures/test';

test.use({ storageState: storage.candidate });

const pictureUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('coach cards show the coach photo and fall back to initials when there is none', async ({ page, guards }) => {
  guards.allowConsoleErrors(); // the broken-photo request is aborted on purpose
  const coach = { headline: 'Coach', bio: '', specialties: [], languages: [], timezone: 'America/Toronto', hourlyRate: 75, durations: [30] };
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: { id: 'candidate-concierge', role: 'ROLE_CANDIDATE' } } }));
  await page.route('**/api/billing/concierge/coaches**', (route) => route.fulfill({ json: { feeRate: 0.2, coaches: [
    { ...coach, id: 'coach-photo', name: 'Ada Lovelace', picture: pictureUrl },
    { ...coach, id: 'coach-initials', name: 'Mira Nair' },
    { ...coach, id: 'coach-broken', name: 'Tom Bell', picture: 'https://photos.invalid/broken-photo.png' },
  ] } }));
  await page.route('**/photos.invalid/**', (route) => route.abort());
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));

  await page.goto('/app/concierge');
  await expect(page.locator('#coach-coach-photo').getByRole('img', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.locator('#coach-coach-initials').getByRole('img')).toHaveCount(0);
  await expect(page.locator('#coach-coach-initials').getByText('MN', { exact: true })).toBeVisible();
  await expect(page.locator('#coach-coach-broken').getByText('TB', { exact: true })).toBeVisible();
});

// JOB-163: each coach opens on its own page with the full profile and the same actions.
test('opens a coach as a standalone profile page and pays from it', async ({ page }) => {
  const ada = {
    id: 'coach-ada', name: 'Ada Lovelace', picture: pictureUrl, headline: 'Staff engineer',
    bio: 'Twelve years mentoring backend engineers through system design interviews and promotions.',
    specialties: ['System design', 'Interview prep'], yearsExperience: 12, languages: ['English', 'French'],
    timezone: 'America/Toronto', hourlyRate: 120, durations: [30, 60],
  };
  let checkout: any = null;
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: { id: 'candidate-concierge', role: 'ROLE_CANDIDATE' } } }));
  await page.route('**/api/billing/concierge/coaches**', (route) => route.fulfill({ json: { feeRate: 0.2, coaches: [ada] } }));
  await page.route('**/api/billing/concierge/coaches/coach-ada', (route) => route.fulfill({ json: { feeRate: 0.2, coach: ada } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));
  await page.route('**/api/billing/concierge/checkout', async (route) => {
    checkout = route.request().postDataJSON();
    await route.fulfill({ json: { url: '/app/concierge?paid=1' } });
  });

  await page.goto('/app/concierge');
  await page.locator('#coach-coach-ada').getByRole('link', { name: 'View profile' }).click();
  await expect(page).toHaveURL(/\/app\/concierge\/coach-ada$/);
  await expect(page.getByRole('heading', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.getByText(ada.bio)).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: /^System design$/ })).toBeVisible();
  await expect(page.getByText('Languages: English, French')).toBeVisible();
  await expect(page.getByText(/12 years/)).toBeVisible();
  await expect(page.getByText(/CA\$120\/hour/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Message' })).toHaveAttribute('href', '/app/messages?coach=coach-ada');

  await page.getByLabel('Session length').selectOption('60');
  await page.getByRole('button', { name: /Pay CA\$120/ }).click();
  await expect.poll(() => checkout).toEqual({ employerId: 'coach-ada', minutes: 60 });
});

test('shows a not-available state for an unknown coach', async ({ page, guards }) => {
  guards.allowConsoleErrors(); // the 404 is expected
  guards.allowFailures('/api/billing/concierge/coaches/missing-coach');
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: { id: 'candidate-concierge', role: 'ROLE_CANDIDATE' } } }));
  await page.route('**/api/billing/concierge/coaches/missing-coach', (route) => route.fulfill({ status: 404, json: { statusCode: 404, message: 'Coach not found' } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));

  await page.goto('/app/concierge/missing-coach');
  await expect(page.getByText('This coach is not available')).toBeVisible();
  await expect(page.getByRole('link', { name: /Back to coaches/ })).toHaveAttribute('href', '/app/concierge');
});

const adaProfile = {
  id: 'coach-ada', name: 'Ada Lovelace', picture: pictureUrl, headline: 'Staff engineer',
  bio: 'Twelve years mentoring backend engineers.', specialties: ['System design'], languages: ['English'],
  timezone: 'America/Toronto', hourlyRate: 120, durations: [30, 60],
};
const signedIn = (page: any) => page.route('**/api/auth/me', (route: any) => route.fulfill({ json: { user: { id: 'candidate-concierge', role: 'ROLE_CANDIDATE' } } }));

// JOB-163 review: a non-Calendly booking confirmed by hand shows the confirmed state, not the booking actions.
test('confirming a non-Calendly booking by hand hides the booking actions', async ({ page }) => {
  let bookings: any[] = [{ id: 'booking-1', counterpartId: 'coach-ada', counterpartName: 'Ada Lovelace', minutes: 60, status: 'unscheduled', durationUrl: 'https://cal.example.com/ada/60' }];
  let scheduled = 0;
  await signedIn(page);
  await page.route('**/api/billing/concierge/coaches/coach-ada', (route) => route.fulfill({ json: { feeRate: 0.2, coach: adaProfile } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings } }));
  await page.route('**/api/billing/concierge/bookings/booking-1/scheduled', async (route) => {
    expect(route.request().method()).toBe('POST');
    scheduled += 1;
    bookings = [{ ...bookings[0], scheduledAt: '2026-12-01T15:00:00.000Z' }];
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto('/app/concierge/coach-ada');
  await page.getByRole('button', { name: 'I booked this time' }).click();
  await expect.poll(() => scheduled).toBe(1);
  await expect(page.getByText(/You confirmed this booking/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'I booked this time' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Book this time' })).toHaveCount(0);
});

// JOB-163 review: switching coaches client-side must not carry over the previous coach's length.
test('moving to another coach resets the session length and price', async ({ page }) => {
  const ben = { id: 'coach-ben', name: 'Ben Carter', headline: 'Recruiter', bio: '', specialties: [], languages: [], timezone: 'America/Toronto', hourlyRate: 75, durations: [30] };
  await signedIn(page);
  await page.route('**/api/billing/concierge/coaches/coach-ada', (route) => route.fulfill({ json: { feeRate: 0.2, coach: adaProfile } }));
  await page.route('**/api/billing/concierge/coaches/coach-ben', (route) => route.fulfill({ json: { feeRate: 0.2, coach: ben } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));

  await page.goto('/app/concierge/coach-ada');
  await page.getByLabel('Session length').selectOption('60');
  await page.evaluate(() => (window as any).next.router.push('/app/concierge/coach-ben'));
  await expect(page.getByRole('heading', { name: 'Ben Carter' })).toBeVisible();
  await expect(page.getByLabel('Session length')).toHaveValue('30');
  await expect(page.getByRole('button', { name: /Pay CA\$37\.50/ })).toBeVisible();
});

// JOB-163 review: a server error is not a missing coach.
test('a server error shows the error state, not the not-available message', async ({ page, guards }) => {
  guards.allowConsoleErrors();
  guards.allowFailures('/api/billing/concierge/coaches/server-error');
  await signedIn(page);
  await page.route('**/api/billing/concierge/coaches/server-error', (route) => route.fulfill({ status: 500, json: { statusCode: 500, message: 'Database is unavailable' } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));

  await page.goto('/app/concierge/server-error');
  await expect(page.getByText('Database is unavailable')).toBeVisible();
  await expect(page.getByText('This coach is not available')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Back to coaches/ })).toHaveAttribute('href', '/app/concierge');
});

// JOB-163 review: no Pay flash while a candidate's open booking is still loading.
test('the pay controls stay hidden until the bookings have loaded', async ({ page }) => {
  let releaseBookings!: () => void;
  const gate = new Promise<void>((resolve) => { releaseBookings = resolve; });
  await signedIn(page);
  await page.route('**/api/billing/concierge/coaches/coach-ada', (route) => route.fulfill({ json: { feeRate: 0.2, coach: adaProfile } }));
  await page.route('**/api/billing/concierge/bookings', async (route) => {
    await gate;
    await route.fulfill({ json: { bookings: [{ id: 'booking-1', counterpartId: 'coach-ada', counterpartName: 'Ada Lovelace', minutes: 60, status: 'unscheduled', durationUrl: 'https://cal.example.com/ada/60' }] } });
  });

  await page.goto('/app/concierge/coach-ada');
  await expect(page.getByRole('heading', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Pay CA\$/ })).toHaveCount(0);
  releaseBookings();
  await expect(page.getByRole('link', { name: 'Book this time' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Pay CA\$/ })).toHaveCount(0);
});

// JOB-163 review: own-profile checkout refusal is explained on the profile page too.
test('paying for your own concierge profile explains why checkout is refused', async ({ page, guards }) => {
  guards.allowConsoleErrors(); // the 400 is expected
  guards.allowFailures('/api/billing/concierge/checkout');
  await signedIn(page);
  await page.route('**/api/billing/concierge/coaches/coach-ada', (route) => route.fulfill({ json: { feeRate: 0.2, coach: adaProfile } }));
  await page.route('**/api/billing/concierge/bookings', (route) => route.fulfill({ json: { bookings: [] } }));
  await page.route('**/api/billing/concierge/checkout', (route) => route.fulfill({ status: 400, json: { statusCode: 400, message: 'You cannot buy hours from yourself' } }));

  await page.goto('/app/concierge/coach-ada');
  await page.getByRole('button', { name: /Pay CA\$/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'belongs to the account you are signed in with' })).toBeVisible();
});
