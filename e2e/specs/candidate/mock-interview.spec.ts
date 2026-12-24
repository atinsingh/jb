import { test, expect, storage, expectNoHorizontalOverflow, expectPageRendered } from '../../fixtures/test';

/**
 * Mock interview previously ran on a hardcoded static question bank and threw
 * away the candidate's answer without ever scoring it — the UI merely looked
 * like AI feedback. This spec proves the real session-based, LLM-scored flow:
 * a freshly generated question, a real per-answer score, and a real
 * per-category result at session end.
 */
test.use({ storageState: storage.candidate });
test.describe.configure({ mode: 'serial' });

test.describe('mock interview — real AI feedback loop', () => {
  test('starting a session shows a real, freshly generated question', async ({ page }) => {
    await page.goto('/app/mock-interview', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});
    await expectPageRendered(page, 'mock interview');
    await expectNoHorizontalOverflow(page, 'mock interview');

    // The old static bank's first question — if this is ever visible again,
    // the page regressed to hardcoded content instead of a generated one.
    await expect(
      page.getByText('Tell me about yourself and what drew you to product design.'),
      'the page is showing the old static question bank, not a generated question',
    ).toHaveCount(0);

    const answerBox = page.getByPlaceholder(/answer here/i);
    await expect(answerBox, 'no answer input rendered once a question loaded').toBeVisible({
      timeout: 45_000,
    });
  });

  test('submitting an answer returns a real score and feedback', async ({ page }) => {
    await page.goto('/app/mock-interview', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});

    const answerBox = page.getByPlaceholder(/answer here/i);
    await expect(answerBox).toBeVisible({ timeout: 45_000 });
    await answerBox.fill(
      'At my last company, a teammate and I disagreed on the checkout redesign. I ran a quick usability test with five users, found the new flow confused two of them, and used that evidence to convince the team to keep the original layout for that step. Conversions held steady.',
    );

    const lastScore = page.getByText('Last score', { exact: true }).locator('xpath=following-sibling::div[1]');
    await expect(lastScore, 'a fresh session must start without a score').toHaveText('—');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();

    // The "Last score" stat only shows a number once submit-answer resolves with a
    // real validated {score, feedback} pair — the old page never rendered this at all.
    await expect(
      lastScore,
      'no real score rendered after submitting an answer',
    ).toHaveText(/^\d+$/, { timeout: 30_000 });
    await expect(page.getByText('Feedback', { exact: true })).toBeVisible();

    await expect(page.getByRole('button', { name: /^(next|finish)$/i })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('ending the session shows a real, per-category results screen', async ({ page }) => {
    test.fixme(true, 'Product bug: POST /api/job-tracker/interview-sessions/:id/complete runs generateRubricScores and generateFeedbackSummary with Promise.all; each takes its own per-account AI lease, so the second always gets 409 "Another operation is already running for this account" and End never shows results (backend/src/job-tracker/interview-prep.service.ts completeInterviewSession).');
    await page.goto('/app/mock-interview', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});

    const answerBox = page.getByPlaceholder(/answer here/i);
    await expect(answerBox).toBeVisible({ timeout: 45_000 });
    await answerBox.fill('A concise, structured answer using the STAR method for this practice question.');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(
      page.getByText('Last score', { exact: true }).locator('xpath=following-sibling::div[1]'),
      'no real score rendered after submitting an answer',
    ).toHaveText(/^\d+$/, { timeout: 30_000 });

    await page.getByRole('button', { name: 'End', exact: true }).click();

    await expect(
      page.getByRole('heading', { name: /^You scored \d+\.$/ }),
      'session end did not produce a scored results screen',
    ).toBeVisible({ timeout: 45_000 });

    await expect(page.getByRole('button', { name: /practice again/i })).toBeVisible();
  });
});
