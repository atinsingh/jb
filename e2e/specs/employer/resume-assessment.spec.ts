import { test, expect, storage } from '../../fixtures/test';
import { api, uniqueId } from '../../support/api';
import * as path from 'path';

test.describe('Employer screening resume assessment', () => {
  test.use({ storageState: storage.employer });

  const applicantId = '64b000000000000000000003';

  async function mockScreening(page) {
    await page.route('**/api/employer/ai/screen', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ranked: [
            {
              applicantId,
              name: 'Ada Lovelace',
              title: 'Backend engineer',
              score: 88,
              rationale: 'Strong fit based on the existing recruiter rubric.',
            },
          ],
        }),
      }),
    );
    await page.route(`**/api/employer/applicants/${applicantId}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          _id: applicantId,
          resumeAssessment: { status: 'NOT_RUN' },
        }),
      }),
    );
  }

  async function mockBudget(page, overrides = {}) {
    await page.route('**/api/employer/applicants/resume-assessment/acquire', (route) =>
      route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ready: true }),
      }),
    );
    await page.route('**/api/employer/applicants/resume-assessment/budget', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'READY',
          spentCredits: 25,
          limitCredits: 100,
          remainingCredits: 75,
          period: 'monthly',
          resetAt: '2026-10-01T00:00:00.000Z',
          ...overrides,
        }),
      }),
    );
  }

  // An ad-hoc upload's result renders only inside its saved review, so the POST must
  // return a sessionId and the saved review must be readable back by that id.
  async function mockAdHocUpload(page: import('@playwright/test').Page, assessment: any, { delayMs = 0 }: { delayMs?: number } = {}) {
    const sessions: any[] = [];
    await page.route('**/api/employer/applicants/resume-assessment/preview?**', async (route) => {
      if (route.request().method() === 'GET') {
        const sessionId = new URL(route.request().url()).searchParams.get('sessionId');
        const session = sessions.find((item) => item.sessionId === sessionId);
        return route.fulfill({ json: session ? { saved: true, ...session } : { saved: false, sessions } });
      }
      expect(route.request().method()).toBe('POST');
      expect(route.request().headers()['content-type'] || '').toContain('multipart/form-data');
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const session = {
        sessionId: '64b000000000000000000011',
        fileName: 'ada.pdf',
        createdAt: '2026-10-08T10:00:00Z',
        assessment,
      };
      sessions.unshift(session);
      return route.fulfill({ status: 201, json: { ...assessment, sessionId: session.sessionId } });
    });
  }

  test.describe('screening page', () => {
    test.skip(true, '/employer/screening is muted: frontend/next.config.js redirects it to /employer/dashboard.');
    test('shows independent ATS and directional signals without changing fit', async ({
      page,
    }) => {
      await mockScreening(page);
      await mockBudget(page);
      await page.route(
        `**/api/employer/applicants/${applicantId}/resume-assessment`,
        (route) =>
          route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'COMPLETE',
              ats: {
                status: 'COMPLETE',
                semanticMatch: 71,
                subScores: { skills: 74, experience: 68 },
                gaps: ['Kubernetes'],
                suggestions: ['Add measurable platform outcomes.'],
              },
              aiContent: {
                status: 'COMPLETE',
                composite: 42,
                detectorVersion: 'jobocate-heuristic-v1',
                weightingVersion: 'weights-v1',
                signals: {
                  vocabularyDiversity: {
                    value: 0.61,
                    likelihood: 31,
                    explanation: 'Lower type-token diversity raises this directional signal.',
                  },
                },
              },
            }),
          }),
      );

      await page.goto('/employer/screening');
      await page.getByText('Ada Lovelace').click();
      await expect(page.getByText('Assessment has not run.')).toBeVisible();
      await expect(page.getByText(/75 of 100 remaining/i)).toBeVisible();
      await expect(page.getByText(/resets Oct 1/i)).toBeVisible();
      await expect(page.getByText(/local content-pattern check uses none/i)).toBeVisible();
      await page.getByRole('button', { name: 'Run resume assessment' }).click();

      await expect(page.getByText('ATS semantic match')).toBeVisible();
      await expect(page.getByText('71/100')).toBeVisible();
      await expect(page.getByText('Good to submit')).toBeVisible();
      await expect(
        page.getByText('Content pattern score'),
      ).toBeVisible();
      await expect(page.getByText('42/100')).toBeVisible();
      await expect(page.getByText(/false positives and false negatives/i)).toBeVisible();
      await expect(page.getByText('Kubernetes')).toBeVisible();

      // Existing recruiter fit semantics remain independent and unchanged.
      await expect(page.getByText('STRONG FIT', { exact: true })).toBeVisible();
      await expect(page.getByText('88', { exact: true })).toBeVisible();
    });

    test('treats the 70-point ATS boundary as improve before submitting', async ({
      page,
    }) => {
      await mockScreening(page);
      await mockBudget(page);
      await page.route(
        `**/api/employer/applicants/${applicantId}/resume-assessment`,
        (route) =>
          route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'COMPLETE',
              ats: { status: 'COMPLETE', semanticMatch: 70 },
              aiContent: {
                status: 'COMPLETE',
                composite: 25,
                signals: {},
                detectorVersion: 'jobocate-heuristic-v1',
                weightingVersion: 'weights-v1',
              },
            }),
          }),
      );

      await page.goto('/employer/screening');
      await page.getByText('Ada Lovelace').click();
      await page.getByRole('button', { name: 'Run resume assessment' }).click();

      await expect(page.getByText('70/100')).toBeVisible();
      await expect(page.getByText('Improve before submitting')).toBeVisible();
    });

    test('shows the free heuristic when the employer ATS budget is exhausted', async ({
      page,
    }) => {
      await mockScreening(page);
      await mockBudget(page, {
        status: 'BUDGET_EXHAUSTED',
        spentCredits: 100,
        remainingCredits: 0,
        reason: 'EMPLOYER_BUDGET_EXHAUSTED',
      });
      await page.route(
        `**/api/employer/applicants/${applicantId}/resume-assessment`,
        (route) =>
          route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'PARTIAL',
              ats: {
                status: 'BUDGET_EXHAUSTED',
                reason: 'EMPLOYER_BUDGET_EXHAUSTED',
                spentCredits: 100,
                limitCredits: 100,
                remainingCredits: 0,
                period: 'monthly',
              },
              aiContent: {
                status: 'COMPLETE',
                composite: 63,
                detectorVersion: 'jobocate-heuristic-v1',
                weightingVersion: 'weights-v1',
                signals: {
                  stockPhrases: {
                    value: 1,
                    likelihood: 100,
                    explanation: 'Matches come only from the versioned Jobocate stock-phrase list.',
                  },
                },
              },
            }),
          }),
      );

      await page.goto('/employer/screening');
      await page.getByText('Ada Lovelace').click();
      await expect(page.getByText(/credits exhausted/i)).toBeVisible();
      await page.getByRole('button', { name: 'Run resume assessment' }).click();

      await expect(page.getByText('Partial assessment')).toBeVisible();
      await expect(page.getByText('63/100')).toBeVisible();
      await expect(page.getByText(/local content-pattern check uses none/i)).toBeVisible();
      await expect(page.getByText(/ATS match was not run because/i)).toBeVisible();
    });
  });

  test('job applications can score an uploaded resume without an applicant', async ({
    page,
  }) => {
    const jobId = '64b0000000000000000000aa';
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }),
      }),
    );
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await mockBudget(page);
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      }),
    );
    await mockAdHocUpload(page, {
      preview: true,
      status: 'COMPLETE',
      ats: {
        status: 'COMPLETE',
        semanticMatch: 71,
        subScores: { skills: 74, experience: 68 },
        gaps: ['Kubernetes'],
        suggestions: ['Add measurable platform outcomes.'],
      },
      aiContent: {
        status: 'COMPLETE',
        composite: 42,
        detectorVersion: 'jobocate-heuristic-v1',
        weightingVersion: 'weights-v1',
        signals: {},
      },
    });

    await page.goto(`/employer/jobs/${jobId}/applications`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .getByLabel('Upload resume for ATS preview')
      .setInputFiles({
        name: 'ada.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-preview'),
      });
    await page.getByRole('button', { name: 'Score uploaded resume' }).click();

    await expect(page.getByText('Ad-hoc ATS preview')).toBeVisible();
    await expect(page.getByText('71/100')).toBeVisible();
    await expect(page.getByText('Good to submit')).toBeVisible();
    await expect(page.getByText('Ada Lovelace')).toHaveCount(0);
  });

  test('keeps the uploaded preview and reacquires its sandbox when the applications tab returns', async ({
    page, guards,
  }) => {
    guards.allowFailures('/resume-assessment/release');
    guards.allowConsoleErrors();
    const jobId = '64b0000000000000000000aa';
    const acquires: string[] = [];
    const releases: string[] = [];
    const reruns: string[] = [];
    const savedReview = {
      sessionId: '64b000000000000000000011',
      fileName: 'ada.pdf',
      createdAt: '2026-10-08T10:00:00Z',
      assessment: {
        preview: true,
        status: 'COMPLETE',
        ats: { status: 'COMPLETE', semanticMatch: 71 },
        aiContent: { status: 'COMPLETE', composite: 42, signals: {} },
      },
    };
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }),
      }),
    );
    await mockBudget(page);
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      }),
    );
    await page.route(
      '**/api/employer/applicants/resume-assessment/acquire',
      (route) => {
        acquires.push(route.request().method());
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ready: true }),
        });
      },
    );
    await page.route(
      '**/api/employer/applicants/resume-assessment/preview?**',
      (route) => {
        if (route.request().method() === 'POST') reruns.push('POST');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            route.request().method() === 'GET'
              ? {
                  saved: true,
                  ...savedReview,
                  sessions: [savedReview],
                }
              : {
                  preview: true,
                  status: 'COMPLETE',
                  ats: { status: 'COMPLETE', semanticMatch: 72 },
                  aiContent: { status: 'COMPLETE', composite: 42, signals: {} },
                },
          ),
        });
      },
    );
    await page.route(
      '**/api/employer/applicants/resume-assessment/release',
      (route) => {
        releases.push(route.request().method());
        return route.fulfill({
          status: releases.length === 1 ? 503 : 200,
          contentType: 'application/json',
          body: JSON.stringify({ released: true }),
        });
      },
    );

    await page.goto(`/employer/jobs/${jobId}/applications`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByRole('heading', { name: 'Backend Engineer' })).toBeVisible();
    await expect.poll(() => acquires.length).toBe(1);
    await expect(page.getByText('ada.pdf')).toBeVisible();
    await expect(page.getByText('71/100')).toHaveCount(0);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
    });

    await expect.poll(() => releases.length).toBe(2);
    expect(releases[0]).toBe('POST');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => acquires.length).toBe(2);
    await expect(page.getByText('ada.pdf')).toBeVisible();
    await expect(page.getByText('71/100')).toHaveCount(0);
    await page.getByRole('button', { name: /ada\.pdf/ }).click();
    await expect(page.getByText('71/100')).toBeVisible();
    await page.getByRole('button', { name: 'Re-run uploaded review' }).click();
    await expect.poll(() => reruns.length).toBe(1);
    await expect(page.getByText('72/100')).toBeVisible();
  });

  test('scores a real uploaded PDF through the employer ATS sandbox without creating an applicant', async ({ page, employerUser }) => {
    test.setTimeout(180_000);
    const job: any = await api.post('/api/employer/jobs', {
      title: `Backend Engineer ${uniqueId('ats-preview')}`,
      companyName: 'E2E ATS Preview Co',
      type: 'Full-time',
      location: 'Remote',
      isRemote: true,
      description: 'Backend engineer required: TypeScript, Node.js, PostgreSQL, Docker, AWS, payment systems, APIs, and cloud deployment.',
      status: 'active',
      visibility: 'public',
    }, employerUser.token);
    const jobId = job.job?._id || job.job?.id;
    expect(jobId).toBeTruthy();

    await page.goto(`/employer/jobs/${jobId}/applications`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Upload resume for ATS preview').setInputFiles(
      path.join(__dirname, '../../fixtures/ats-preview.pdf'),
    );
    await page.getByRole('button', { name: 'Score uploaded resume' }).click();

    await expect(page.getByText('Ad-hoc ATS preview')).toBeVisible();
    await expect(page.getByText('ATS semantic match')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText(/\d+\/100/).first()).toBeVisible();
    const applicants: any = await api.get(`/api/employer/applicants?jobId=${jobId}`, employerUser.token);
    expect(Array.isArray(applicants) ? applicants : applicants.applicants || []).toHaveLength(0);
  });

  test('waits for ATS acquisition before requesting the budget on first visit', async ({ page }) => {
    const jobId = '64b0000000000000000000aa';
    let sandboxReady = false;
    let budgetBeforeReady = false;
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }) }),
    );
    // The budget renders inside the selected applicant's assessment panel, so one applicant is needed.
    const applicant = { _id: applicantId, candidateName: 'Ada Lovelace', stage: 'applied', resumeAssessment: { status: 'NOT_RUN' } };
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({ json: [applicant] }),
    );
    await page.route(`**/api/employer/applicants/${applicantId}`, (route) => route.fulfill({ json: applicant }));
    await page.route(`**/api/employer/applicants/${applicantId}/resume`, (route) =>
      route.fulfill({ json: { fileName: 'resume.pdf', text: 'Ada resume.' } }),
    );
    await page.route('**/api/employer/applicants/resume-assessment/acquire', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      sandboxReady = true;
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ready: true }) });
    });
    await page.route('**/api/employer/applicants/resume-assessment/budget', (route) => {
      budgetBeforeReady ||= !sandboxReady;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(sandboxReady
          ? { status: 'READY', spentCredits: 0, limitCredits: 100, remainingCredits: 100 }
          : { status: 'CONFIGURATION_ERROR', reason: 'EMPLOYER_ATS_CONFIGURATION_ERROR' }),
      });
    });
    await page.route('**/api/employer/applicants/resume-assessment/preview?**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: false }) }),
    );

    await page.goto(`/employer/jobs/${jobId}/applications`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Backend Engineer' })).toBeVisible();
    await expect(page.getByText('credits: 100 of 100 remaining this month.')).toBeVisible();
    expect(budgetBeforeReady).toBe(false);
  });

  test('renews the ATS sandbox while the applications page remains visible', async ({ page }) => {
    const jobId = '64b0000000000000000000aa';
    let acquires = 0;
    await page.clock.install();
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }) }),
    );
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    );
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await page.route('**/api/employer/applicants/resume-assessment/acquire', (route) => {
      acquires += 1;
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ready: true }) });
    });
    await page.route('**/api/employer/applicants/resume-assessment/budget', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'READY' }) }),
    );
    await page.route('**/api/employer/applicants/resume-assessment/preview?**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: false }) }),
    );

    await page.goto(`/employer/jobs/${jobId}/applications`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => acquires).toBe(1);
    await page.clock.fastForward(5 * 60 * 1000);
    await expect.poll(() => acquires).toBe(2);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.fastForward(16 * 60 * 1000);
    expect(acquires).toBe(2);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => acquires).toBe(3);
  });

  test('explains that ATS matching stopped because the scoring container became unavailable', async ({
    page,
  }) => {
    const jobId = '64b0000000000000000000aa';
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }),
      }),
    );
    await mockBudget(page);
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      }),
    );
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await mockAdHocUpload(page, {
      preview: true,
      status: 'PARTIAL',
      ats: {
        status: 'ATS_INTERRUPTED',
        reason: 'EMPLOYER_ATS_SANDBOX_RELEASED',
        harness: 'ats',
      },
      aiContent: {
        status: 'COMPLETE',
        composite: 32,
        detectorVersion: 'jobocate-heuristic-v1',
        weightingVersion: 'weights-v1',
        signals: {},
      },
    });

    await page.goto(`/employer/jobs/${jobId}/applications`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .getByLabel('Upload resume for ATS preview')
      .setInputFiles({
        name: 'ada.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-preview'),
      });
    await page.getByRole('button', { name: 'Score uploaded resume' }).click();

    await expect(
      page.getByText(/scoring container became unavailable/i),
    ).toBeVisible();
    await expect(
      page.getByText('ATS matching failed during execution. Retry the assessment.'),
    ).toHaveCount(0);
  });

  test('keeps an ATS preview running when the tab loses focus', async ({
    page,
  }) => {
    const jobId = '64b0000000000000000000aa';
    const releases: string[] = [];
    await page.route(`**/api/employer/jobs/${jobId}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ job: { _id: jobId, title: 'Backend Engineer' } }),
      }),
    );
    await mockBudget(page);
    await page.route('**/api/employer/applicants?**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      }),
    );
    await page.route(
      '**/api/employer/applicants/resume-assessment/release',
      (route) => {
        releases.push(route.request().method());
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ released: true }),
        });
      },
    );
    await page.route(`**/api/employer/candidate-search/for-job/${jobId}`, (route) =>
      route.fulfill({ json: { candidates: [] } }),
    );
    await mockAdHocUpload(
      page,
      {
        preview: true,
        status: 'COMPLETE',
        ats: { status: 'COMPLETE', semanticMatch: 71 },
        aiContent: { status: 'COMPLETE', composite: 42, signals: {} },
      },
      { delayMs: 1500 },
    );

    await page.goto(`/employer/jobs/${jobId}/applications`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .getByLabel('Upload resume for ATS preview')
      .setInputFiles({
        name: 'ada.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-preview'),
      });
    await page.getByRole('button', { name: 'Score uploaded resume' }).click();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.getByText('71/100')).toBeVisible();
    expect(releases).toHaveLength(0);
  });
});
