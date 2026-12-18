import { test, expect } from '../../fixtures/test';
import { createUser, type TestUser } from '../../support/api';

// Logout revokes every session of the user (Supabase global sign-out), so these
// tests sign in their own throwaway users rather than the shared storage states.
test.use({ storageState: { cookies: [], origins: [] } });

async function signIn(page: any, user: TestUser) {
  const loginPath =
    user.role === 'ROLE_EMPLOYER' ? '/app/login?as=employer' : '/app/login';
  await page.goto(loginPath, { waitUntil: 'domcontentloaded' });
  await page.fill('input[name="email"]', user.email);
  await page.fill('input[name="password"]', user.password);
  await page.locator('form').getByRole('button', { name: /^log in$/i }).click();
  await page.waitForFunction(
    () => document.cookie.split(/;\s*/).some((cookie) => /^sb-.*-auth-token/.test(cookie)),
    null,
    { timeout: 30_000 },
  );
}

test.describe('Candidate top-nav logout', () => {
  test('logged-in candidates can log out from the top navigation', async ({ page }) => {
    const candidate = await createUser('ROLE_CANDIDATE', 'top-nav-logout-candidate');
    await signIn(page, candidate);
    await page.goto('/app/dashboard', { waitUntil: 'domcontentloaded' });

    const header = page.getByRole('banner');
    const logout = header.getByRole('button', { name: 'Log out', exact: true });
    await expect(logout).toBeVisible();
    await expect(logout).toBeEnabled();

    await logout.focus();
    await expect(logout).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/app\/login/);
    await expect(page.getByRole('button', { name: 'Log out', exact: true })).toHaveCount(0);

    await page.goto('/app/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/app\/login/);
  });
});

test.describe('Employer top-nav logout', () => {
  test('logged-in employers can log out from the top navigation', async ({ page }) => {
    const employer = await createUser('ROLE_EMPLOYER', 'top-nav-logout-employer');
    await signIn(page, employer);
    await page.goto('/employer/dashboard', { waitUntil: 'domcontentloaded' });

    const header = page.locator('#employer-v3-shell');
    const logout = header.getByRole('button', { name: 'Log out', exact: true });
    await expect(logout).toBeVisible();
    await expect(logout).toBeEnabled();

    await logout.focus();
    await expect(logout).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/app\/login/);
    await expect(page.getByRole('button', { name: 'Log out', exact: true })).toHaveCount(0);

    await page.goto('/employer/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/app\/login/);
  });
});
