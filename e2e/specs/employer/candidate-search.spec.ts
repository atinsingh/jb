import { test, expect, storage } from '../../fixtures/test';

test.use({ storageState: storage.employer });

const ada = {
  candidateId: 'ada',
  name: 'Ada Lovelace',
  headline: 'Backend engineer',
  location: 'London',
  targetRoles: ['Senior Backend Engineer'],
  matchedRoles: ['Senior Backend Engineer'],
  skills: ['TypeScript'],
  experience: [
    { title: 'Staff Engineer', company: 'Acme Analytics', location: 'London', startDate: '2020-01', endDate: '', current: true },
    { title: 'Developer', company: 'Globex', location: '', startDate: '2016-01', endDate: '2019-12', current: false },
  ],
};
const grace = {
  candidateId: 'grace',
  name: 'Grace Hopper',
  headline: '',
  location: '',
  targetRoles: ['Compiler Engineer'],
  matchedRoles: [],
  skills: [],
  experience: [],
};

test('candidate search is in the employer nav and shows the matched person', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/employer/candidate-search') && !url.includes('/for-job/')) {
      calls += 1;
      expect(new URL(url).searchParams.get('q')).toBe('Ada');
      await route.fulfill({ json: { candidates: [ada], page: 1, limit: 20, total: 1 } });
      return;
    }
    if (url.includes('/api/auth/me')) {
      await route.fulfill({ json: { user: { role: 'ROLE_EMPLOYER', name: 'E2E Employer' } } });
      return;
    }
    await route.fulfill({ json: {} });
  });

  await page.goto('/employer/dashboard');
  await page.getByRole('navigation', { name: 'Employer primary' }).getByRole('link', { name: 'Candidates' }).click();
  await expect(page).toHaveURL(/\/employer\/search$/);
  expect(calls).toBe(0);
  await page.getByLabel('Name or skill').fill('Ada');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(page.getByText('Senior Backend Engineer')).toBeVisible();
  await expect(page.getByText('TypeScript')).toBeVisible();
  await expect(page.getByText('Showing 1–1 of 1')).toBeVisible();
  await expect(page.getByText('Bob Other')).toHaveCount(0);
  expect(calls).toBe(1);
});

// JOB-164: each result shows the experience the candidate entered on their profile.
test('search results show profile experience, or say none was added', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/employer/candidate-search')) {
      await route.fulfill({ json: { candidates: [ada, grace], page: 1, limit: 20, total: 2 } });
      return;
    }
    if (url.includes('/api/auth/me')) {
      await route.fulfill({ json: { user: { role: 'ROLE_EMPLOYER', name: 'E2E Employer' } } });
      return;
    }
    await route.fulfill({ json: {} });
  });

  await page.goto('/employer/search');
  await page.getByLabel('Role').fill('Engineer');
  await page.getByRole('button', { name: 'Search' }).click();

  const adaCard = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Ada Lovelace' }) });
  const roles = adaCard.getByRole('list', { name: 'Experience' }).getByRole('listitem');
  await expect(roles).toHaveCount(2);
  await expect(roles.nth(0)).toContainText('Staff Engineer');
  await expect(roles.nth(0)).toContainText('Acme Analytics');
  await expect(roles.nth(0)).toContainText('2020-01 – Present');
  await expect(roles.nth(1)).toContainText('Developer');
  await expect(roles.nth(1)).toContainText('Globex');
  await expect(roles.nth(1)).toContainText('2016-01 – 2019-12');

  const graceCard = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Grace Hopper' }) });
  await expect(graceCard.getByText('No experience added')).toBeVisible();
  await expect(graceCard.getByRole('list', { name: 'Experience' })).toHaveCount(0);
});

test('a posted job shows recommended candidates from the résumé database', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/employer/candidate-search/for-job/')) {
      await route.fulfill({ json: { candidates: [ada] } });
      return;
    }
    if (url.includes('/api/auth/me')) {
      await route.fulfill({ json: { user: { role: 'ROLE_EMPLOYER', name: 'E2E Employer' } } });
      return;
    }
    if (url.includes('/api/employer/jobs/')) {
      await route.fulfill({ json: { job: { _id: 'job-1', title: 'Senior Backend Engineer', skills: ['TypeScript'] } } });
      return;
    }
    await route.fulfill({ json: {} });
  });

  await page.goto('/employer/jobs/job-1/applications');
  const recommended = page.getByRole('region', { name: 'Recommended candidates' });
  await expect(recommended.getByText('Ada Lovelace')).toBeVisible();
  await expect(recommended.getByText('Senior Backend Engineer')).toBeVisible();
  await expect(recommended.getByText('Staff Engineer at Acme Analytics · 2020-01 – Present')).toBeVisible();
  await expect(recommended.getByText('+1 earlier role')).toBeVisible();
  await expect(recommended.getByRole('link', { name: 'Search candidates' })).toHaveAttribute('href', '/employer/search');
});
