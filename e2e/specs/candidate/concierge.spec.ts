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
