import { createHash } from 'crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { LiteLlmCandidateResumeReviewAgent } from './candidate-resume-review.agent';

describe('LiteLlmCandidateResumeReviewAgent session runtime', () => {
  const aliases = { resolveAutomaticForUser: jest.fn() };
  const budget = { withCandidateLease: jest.fn() };
  const quota = { enforceQuota: jest.fn(), consumeCredit: jest.fn() };
  const adapter = {
    id: 'opencode', displayName: 'OpenCode', bootstrap: jest.fn(),
    turnCommand: jest.fn(), parseOutput: jest.fn(),
  };
  const registry = { forProvider: jest.fn(() => adapter) };
  const sandbox = { provision: jest.fn(), writeFiles: jest.fn(), exec: jest.fn(), destroy: jest.fn() };
  const matcher = { analyze: jest.fn() };
  const session = {
    _id: 'compare-session-1', status: 'provisioning', sandboxId: undefined as string | undefined,
    failureReason: undefined as string | undefined,
    failureDetail: undefined as string | undefined,
    save: jest.fn(),
  };
  const sessionModel = { create: jest.fn(), findOne: jest.fn(), find: jest.fn() };
  let agent: LiteLlmCandidateResumeReviewAgent;

  const reviewJson = (annotations: any[]) => JSON.stringify({
    atsExplanation: 'Sections are machine-readable but some bullets need detail.',
    matchExplanation: 'The resume shows TypeScript but lacks AWS evidence.',
    matched: ['TypeScript'], missing: ['AWS'], annotations,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    aliases.resolveAutomaticForUser.mockResolvedValue({
      alias: 'bedrock/nova-2-lite/low', provider: 'bedrock', model: 'nova-2-lite',
      effort: 'low', label: 'Nova 2 Lite', maxOutputTokens: 4096, maxInputTokens: 128000,
    });
    budget.withCandidateLease.mockImplementation(async (_u, _s, _a, run) =>
      run({ apiKey: 'candidate-key' }, ['usageContext=candidate_ats_review']),
    );
    quota.enforceQuota.mockResolvedValue(undefined);
    quota.consumeCredit.mockResolvedValue(undefined);
    adapter.bootstrap.mockImplementation((input: any) => ({ env: { HOME: '/workspace' }, files: input.contextFiles, command: ['agent'] }));
    adapter.turnCommand.mockReturnValue(['agent', 'review']);
    adapter.parseOutput.mockImplementation((stdout: string) => ({ response: stdout, activities: [] }));
    sandbox.provision.mockResolvedValue({ sandboxId: 'candidate-ats-box-1' });
    sandbox.writeFiles.mockResolvedValue(undefined);
    sandbox.destroy.mockResolvedValue(undefined);
    matcher.analyze.mockResolvedValue({
      semanticMatch: 67,
      subScores: { keywordMatch: 64, skillsCoverage: 70, sectionCompleteness: 82 },
      keywordGaps: ['AWS'], injectableKeywords: [], suggestions: ['Clarify impact.'],
    });
    session.status = 'provisioning';
    session.sandboxId = undefined;
    session.failureReason = undefined;
    session.failureDetail = undefined;
    session.save.mockResolvedValue(undefined);
    sessionModel.create.mockResolvedValue(session);
    sessionModel.findOne.mockReturnValue({ sort: () => ({ lean: () => ({ exec: async () => null }) }) });
    sessionModel.find.mockReturnValue({ exec: async () => [] });
    sandbox.exec.mockResolvedValue({
      exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'one', section: 'experience', severity: 'warning', message: 'Too vague', fix: 'Name the outcome', quote: 'Built payment services for clients' },
      ]),
    });
    agent = new (LiteLlmCandidateResumeReviewAgent as any)(
      sessionModel, aliases, budget, quota, registry, sandbox, matcher,
    );
  });

  it('runs Resume-Matcher and the detailed reviewer inside one persisted agent sandbox session', async () => {
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'TypeScript and AWS',
    } as any);

    expect(sessionModel.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', resumeId: 'resume-1', status: 'provisioning', harness: 'opencode',
    }));
    expect(aliases.resolveAutomaticForUser).toHaveBeenCalledWith('user-1');
    expect(sandbox.provision).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'compare-session-1', harness: 'opencode',
    }));
    expect(matcher.analyze).toHaveBeenCalledWith(expect.objectContaining({
      sandboxId: 'candidate-ats-box-1', alias: 'bedrock/nova-2-lite/low',
    }));
    expect(adapter.bootstrap).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'resume-review' }));
    expect(adapter.turnCommand).toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      source: 'agent-session', sessionId: 'compare-session-1', harness: 'opencode',
      ats: expect.objectContaining({ score: 82 }),
      match: expect.objectContaining({ coverage: 67, missing: ['AWS'] }),
      annotations: [expect.objectContaining({ quote: 'Built payment services for clients' })],
    }));
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(sandbox.destroy).toHaveBeenCalledWith('candidate-ats-box-1');
  });

  it('preserves a valid saved review when usage reconciliation is temporarily unavailable', async () => {
    budget.withCandidateLease.mockImplementation(async (_u, _s, _a, run) => {
      await run({ apiKey: 'candidate-key' }, []);
      throw Object.assign(new Error('Usage is being reconciled'), { code: 'AI_USAGE_RECONCILING' });
    });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'TypeScript' });
    expect(result.annotations).toHaveLength(1);
    expect(session.status).toBe('completed');
    expect(sandbox.destroy).toHaveBeenCalled();
  });

  it('keeps a verbatim summary from an equivalent heading and drops invented extraction', async () => {
    const resumeText = [
      'Alex Chen',
      'Engineering Description',
      'Designed distributed systems for Example Co.',
      'Engineer',
      'Example Co',
    ].join('\n');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({
        atsExplanation: 'The introduction is present under another heading.',
        matchExplanation: 'Example Co is named.',
        matched: ['TypeScript'],
        missing: ['AWS'],
        annotations: [{
          id: 'one', section: 'summary', severity: 'warning',
          message: 'Name the system.', fix: 'Ask which billing system.',
          quote: 'Designed distributed systems for Example Co.',
        }],
        extracted: {
          summary: 'Designed distributed systems for Example Co. Led a team of 40.',
          experience: [{ title: 'Engineer', company: 'Example Co', achievements: ['Invented a 40% speedup.'] }],
        },
        absentSections: ['summary', 'skills'],
      }),
    });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription: 'Backend engineer',
    });

    expect(result.extracted?.summary).toBe('Designed distributed systems for Example Co.');
    expect(result.extracted?.experience).toEqual([
      expect.objectContaining({ title: 'Engineer', company: 'Example Co' }),
    ]);
    expect(JSON.stringify(result.extracted)).not.toMatch(/40%/);
    expect(result.absentSections).toEqual(['skills']);
    const rules = adapter.bootstrap.mock.calls[0][0].contextFiles.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).toMatch(/Engineering Description/);
    expect(rules).toMatch(/customSections/);
  });

  it('keeps turn-1 extracted sections when a repair turn returns an empty extracted object', async () => {
    const resumeText = [
      'Alex Chen',
      'Built payment services for clients',
      'Reduced deployment time with automation',
      'Documented production support workflows',
    ].join('\n');
    sandbox.exec
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          atsExplanation: 'Readable.',
          matchExplanation: 'Partial.',
          matched: ['TypeScript'],
          missing: ['AWS'],
          annotations: [{ id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' }],
          extracted: {
            fullName: 'Alex Chen',
            experience: [{ title: 'Built payment services for clients' }],
          },
          absentSections: ['education'],
        }),
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          atsExplanation: 'Readable.',
          matchExplanation: 'Partial.',
          matched: ['TypeScript'],
          missing: ['AWS'],
          annotations: [
            { id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' },
            { id: '2', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Reduced deployment time with automation' },
            { id: '3', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Documented production support workflows' },
          ],
          extracted: {},
          absentSections: [],
        }),
      });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription: 'Backend engineer',
    });

    expect(result.extracted?.fullName).toBe('Alex Chen');
    expect(result.absentSections).toEqual(['education']);
  });

  it('requests extraction in a repair turn when an original file review omits extracted', async () => {
    const resumeText = [
      'Alex Chen',
      'Engineering Description',
      'Built payment services for clients',
    ].join('\n');
    sandbox.exec
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: reviewJson([
          { id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' },
        ]),
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          atsExplanation: 'Readable.',
          matchExplanation: 'Partial.',
          matched: ['TypeScript'],
          missing: ['AWS'],
          annotations: [
            { id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' },
          ],
          extracted: {
            fullName: 'Alex Chen',
            summary: 'Built payment services for clients',
          },
          absentSections: ['skills'],
        }),
      });

    const result = await agent.review({
      userId: 'user-1',
      resumeId: 'resume-1',
      resumeText,
      jobDescription: 'Backend engineer',
      originalFile: { filename: 'source.pdf', bytes: Buffer.from('%PDF-1.4') },
    });

    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(result.extracted?.summary).toBe('Built payment services for clients');
    expect(result.absentSections).toEqual(['skills']);
  });

  it('stops without an extraction turn once an annotation repair returns no grounded suggestions (JOB-177)', async () => {
    const resumeText = ['Alex Chen', 'Engineering Description', 'Built payment services for clients'].join('\n');
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: ['TypeScript'], missing: ['AWS'],
        annotations: [{ id: 'bad', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' }],
        extracted: {}, absentSections: [],
      }) })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: ['TypeScript'], missing: ['AWS'],
        annotations: [], extracted: {}, absentSections: [],
      }) });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription: 'Backend engineer',
      originalFile: { filename: 'source.pdf', bytes: Buffer.from('%PDF-1.4') },
    })).rejects.toThrow(/grounded comments/);
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('places an original binary PDF in the temporary agent workspace', async () => {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
    await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'TypeScript and AWS', originalFile: { filename: 'source.pdf', bytes },
    });
    expect(sandbox.provision).toHaveBeenCalledWith(expect.objectContaining({
      files: expect.arrayContaining([
        { path: 'ORIGINAL_RESUME.pdf', bytes },
      ]),
    }));
  });

  it('does not leave container filenames in compare comments', async () => {
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({
        atsExplanation: 'ATS_RESULT.json shows gaps from MISSING_SECTIONS.json.',
        matchExplanation: 'JOB.txt asks for AWS.',
        matched: ['TypeScript'],
        missing: ['AWS'],
        annotations: [{
          id: 'one', section: 'experience', severity: 'warning',
          message: 'JOB.txt requires AWS',
          fix: 'Add AWS only if RESUME.txt already shows it',
          quote: 'Built payment services for clients',
        }],
      }),
    });
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'TypeScript and AWS',
    });
    const spoken = [
      result.ats.explanation, result.match.explanation,
      ...result.annotations.map((item) => `${item.message} ${item.fix}`),
    ].join(' ');
    expect(spoken).not.toMatch(/JOB\.txt|RESUME\.txt|ATS_RESULT\.json|MISSING_SECTIONS\.json/);
    expect(result.annotations[0].message).toContain('the job description');
    expect(result.annotations[0].quote).toBe('Built payment services for clients');
    const rules = adapter.bootstrap.mock.calls[0][0].contextFiles.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).toMatch(/never name workspace files/i);
  });

  it('rejects invented metrics in a fix even when its quotation is grounded', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
      { id: 'bad', section: 'experience', severity: 'warning', message: 'Add reliability', fix: 'Achieved 99.95% uptime for 500 customers', quote: 'Built payment services for clients' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Reliable backend services' });
    expect(result.annotations.map(a => a.fix).join(' ')).not.toMatch(/99\.95|500/);
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    const rules = adapter.bootstrap.mock.calls[0][0].contextFiles.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).toMatch(/only if.*true/i);
  });

  it('does not infer current employment from a closed date range', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stdout: reviewJson([
      { id: 'bad', section: 'experience', message: 'The candidate is currently employed', fix: 'Clarify team context', quote: 'Built payment services for clients' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Backend engineer' });
    expect(result.annotations.map(a => a.message).join(' ')).not.toContain('currently employed');
  });

  it('assigns unique highlight identifiers when the model repeats an id', async () => {
    sandbox.exec.mockResolvedValue({ exitCode: 0, stdout: reviewJson(['Built payment services for clients', 'Reduced deployment time with automation'].map(quote => ({ id: 'same', section: 'experience', message: 'Clarify impact', fix: 'Ask about the outcome', quote }))) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients\nReduced deployment time with automation', jobDescription: 'Backend engineer' });
    expect(new Set(result.annotations.map(a => a.id)).size).toBe(2);
  });

  it('rejects unsupported derived metrics in the review explanation', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stdout: reviewJson([
      { id: 'bad', section: 'experience', message: 'The optimization is a 6x speedup', fix: 'Describe the business impact', quote: 'Built payment services for clients' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Reliable backend services' });
    expect(result.annotations.map(a => a.message).join(' ')).not.toContain('6x');
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
  });

  it('rejects invented replacement claims without numeric metrics', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stdout: reviewJson([
      { id: 'bad', section: 'experience', message: 'Missing collaboration', fix: "Add a collaboration-focused bullet: 'Led code reviews and contributed to team standardization on TypeScript patterns, improving code quality and reducing onboarding time for junior engineers.'", quote: 'Built payment services for clients' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Reliable backend services' });
    expect(result.annotations.map(a => a.fix).join(' ')).not.toContain('Led code reviews');
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
  });

  it('rejects fill-in-the-blank achievements instead of presenting them as fixes', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
      { id: 'bad', section: 'experience', severity: 'warning', message: 'Clarify impact', fix: 'Improved throughput by X% and enabled daily reconciliation cycles.', quote: 'Built payment services for clients' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Reliable backend services' });
    expect(result.annotations.map(a => a.fix).join(' ')).not.toContain('X%');
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
  });

  it('rejects a contact-only verdict when source text visibly contains professional sections', async () => {
    matcher.analyze.mockResolvedValueOnce({
      semanticMatch: 0,
      subScores: { keywordMatch: 0, skillsCoverage: 0, sectionCompleteness: 0 },
      keywordGaps: [], injectableKeywords: [], suggestions: [],
    });
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: reviewJson([
      { id: 'one', section: 'personal', severity: 'critical', message: 'Only contact details', fix: 'Add experience', quote: 'john.doe@example.com' },
    ]).replace('Sections are machine-readable but some bullets need detail.', 'The resume contains only contact information') });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1',
      resumeText: 'John Doe\njohn.doe@example.com\nSummary\nDeveloper with experience deploying containerised services.\nExperience\nSoftware Engineer at Example Co\nDeployed 8 Kubernetes services.',
      jobDescription: 'Kubernetes engineer',
    })).rejects.toThrow(/contradicts the original résumé/i);
  });

  it('does not reuse a completed review when the résumé or job text changed', async () => {
    const prior = {
      result: {
        source: 'agent-session', sessionId: 'saved-review', harness: 'claude-code',
        modelAlias: 'anthropic/claude-haiku-4-5/low', ats: { score: 70, findings: [] },
        match: { coverage: 60, matched: [], missing: [], keywordCount: 0 }, annotations: [],
      },
    };
    sessionModel.findOne.mockImplementation((query) => ({
      sort: () => ({ lean: () => ({ exec: async () => (query.jobDescriptionHash && query.resumeTextHash ? null : prior) }) }),
    }));
    sandbox.exec.mockResolvedValue({
      exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'one', section: 'experience', severity: 'warning', message: 'Too vague', fix: 'Name the outcome', quote: 'A later extraction' },
      ]),
    });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1',
      resumeText: 'A later extraction of the same file',
      jobDescription: 'A different posting',
    });

    expect(sandbox.provision).toHaveBeenCalled();
    expect(result.sessionId).toBe('compare-session-1');
  });

  it('reuses a completed identical review on reopen without consuming another credit', async () => {
    const prior = {
      result: {
        source: 'agent-session', sessionId: 'earlier-session', harness: 'claude-code',
        modelAlias: 'anthropic/claude-haiku-4-5/low', ats: { score: 70, findings: [] },
        match: { coverage: 60, matched: [], missing: [], keywordCount: 0 }, annotations: [],
      },
    };
    sessionModel.findOne.mockReturnValue({ sort: () => ({ lean: () => ({ exec: async () => prior }) }) });
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    });
    expect(result.sessionId).toBe('earlier-session');
    expect(sessionModel.create).not.toHaveBeenCalled();
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(sandbox.provision).not.toHaveBeenCalled();
  });

  it('returns an in-flight same-pair session without starting another sandbox', async () => {
    const resumeText = 'Built payment services for clients';
    const jobDescription = 'Backend engineer';
    const running = {
      _id: 'running-session',
      status: 'active',
      jobDescriptionHash: createHash('sha256').update(jobDescription).digest('hex'),
      resumeTextHash: createHash('sha256').update(resumeText).digest('hex'),
    };
    sessionModel.find.mockReturnValue({ exec: async () => [running] });

    const started = await agent.beginReview({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription,
    });

    expect(started).toEqual({ pending: true, sessionId: 'running-session' });
    expect(sandbox.provision).not.toHaveBeenCalled();
    expect(sessionModel.create).not.toHaveBeenCalled();
  });

  it('returns a new session id before the sandbox review finishes', async () => {
    let releaseExec: (value: { exitCode: number; stdout: string; stderr: string }) => void = () => undefined;
    sandbox.exec.mockReturnValue(new Promise((resolve) => { releaseExec = resolve; }));
    try {
      const started = await agent.beginReview({
        userId: 'user-1', resumeId: 'resume-1',
        resumeText: 'Built payment services for clients',
        jobDescription: 'Backend engineer',
      });
      expect(started).toEqual({ pending: true, sessionId: 'compare-session-1' });
    } finally {
      releaseExec({
        exitCode: 0, stderr: '', stdout: reviewJson([
          { id: 'one', section: 'experience', severity: 'warning', message: 'Too vague', fix: 'Name the outcome', quote: 'Built payment services for clients' },
        ]),
      });
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

  it('calls onComplete with the result when the background review resolves (JOB-161)', async () => {
    let releaseExec: (value: { exitCode: number; stdout: string; stderr: string }) => void = () => undefined;
    sandbox.exec.mockReturnValue(new Promise((resolve) => { releaseExec = resolve; }));
    const completed = new Promise<any>((resolve) => {
      void agent.beginReview({
        userId: 'user-1', resumeId: 'resume-1',
        resumeText: 'Built payment services for clients',
        jobDescription: 'Backend engineer',
      }, { onComplete: resolve }).then((started) => {
        expect(started).toEqual({ pending: true, sessionId: 'compare-session-1' });
        releaseExec({
          exitCode: 0, stderr: '', stdout: reviewJson([
            { id: 'one', section: 'experience', severity: 'warning', message: 'Too vague', fix: 'Name the outcome', quote: 'Built payment services for clients' },
          ]),
        });
      });
    });
    const result = await completed;
    expect(result).toEqual(expect.objectContaining({ sessionId: 'compare-session-1', match: expect.objectContaining({ coverage: 67 }) }));
  });

  it('waits out a short overlapping model call instead of failing the written review', async () => {
    let busy = true;
    budget.withCandidateLease.mockImplementation(async (_u, _s, _a, run) => {
      if (busy) {
        busy = false;
        throw Object.assign(new Error('Another operation is already running for this account. Nothing was started.'), { code: 'AI_BUDGET_OPERATION_IN_PROGRESS' });
      }
      return run({ apiKey: 'candidate-key' }, ['usageContext=candidate_ats_review']);
    });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    });

    expect(result.sessionId).toBe('compare-session-1');
    expect(session.status).not.toBe('failed');
  });

  it('starts a review for a changed job instead of failing while the previous comparison is still running', async () => {
    let busy = true;
    budget.withCandidateLease.mockImplementation(async (_u, _s, _a, run) => {
      if (busy) throw Object.assign(new Error('Another operation is already running for this account. Nothing was started.'), { code: 'AI_BUDGET_OPERATION_IN_PROGRESS' });
      return run({ apiKey: 'candidate-key' }, ['usageContext=candidate_ats_review']);
    });
    const running = {
      _id: 'running-session', status: 'active', sandboxId: 'running-box',
      jobDescriptionHash: 'old-job', resumeTextHash: 'old-resume',
      failureReason: undefined as string | undefined,
      save: jest.fn().mockResolvedValue(undefined),
    };
    sessionModel.find.mockReturnValue({ exec: async () => [running] });
    sandbox.destroy.mockImplementation(async (id: string) => {
      if (id === 'running-box') busy = false;
    });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'New role',
    } as any);

    expect(running.status).toBe('failed');
    expect(running.failureReason).toBe('SUPERSEDED');
    expect(sandbox.destroy).toHaveBeenCalledWith('running-box');
    expect(result.sessionId).toBe('compare-session-1');
  });

  it('starts a new paid review only when refresh is explicitly requested', async () => {
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    }, { forceRefresh: true });
    expect(result.sessionId).toBe('compare-session-1');
    expect(sessionModel.findOne).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('completes with no suggestions in one turn when the résumé needs no changes (JOB-177)', async () => {
    const lines = ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'];
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: reviewJson([]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: lines.join('\n'), jobDescription: 'Backend engineer' });
    expect(result.annotations).toHaveLength(0);
    expect(sandbox.exec).toHaveBeenCalledTimes(1);
    expect(session.status).toBe('completed');
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(adapter.turnCommand.mock.calls.map((call: any[]) => call[1]).some((prompt: string) => /REPAIR REQUIRED/.test(prompt))).toBe(false);
    const rules = adapter.bootstrap.mock.calls[0][0].contextFiles.find((file: any) => file.path === 'AGENTS.md');
    expect(rules.contents).toMatch(/empty annotations list/i);
  });

  it('does not ask for more suggestions when the review returns a few grounded ones (JOB-177)', async () => {
    const lines = ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'];
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stdout: reviewJson([{ id: 'item-0', section: 'experience', message: 'Clarify impact', fix: 'Describe the factual outcome', quote: lines[0] }]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: lines.join('\n'), jobDescription: 'Backend engineer' });
    expect(sandbox.exec).toHaveBeenCalledTimes(1);
    expect(result.annotations).toHaveLength(1);
  });

  it('fails instead of showing no suggestions when a repair turn drops ungrounded findings to an empty list (JOB-177)', async () => {
    const lines = ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'];
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([{ id: 'bad', section: 'experience', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' }]) })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([]) });
    await expect(agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: lines.join('\n'), jobDescription: 'Backend engineer' }))
      .rejects.toThrow(/grounded comments/);
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(adapter.turnCommand.mock.calls[1][1]).toMatch(/REPAIR REQUIRED/);
    expect(adapter.turnCommand.mock.calls[1][1]).not.toMatch(/empty annotations list/i);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(session.status).toBe('failed');
  });

  it('keeps grounded suggestions without a repair turn when some quotes are dropped (JOB-177)', async () => {
    const lines = ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'];
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
      { id: 'one', section: 'experience', message: 'Clarify impact', fix: 'Describe the factual outcome', quote: lines[0] },
      { id: 'bad', section: 'experience', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' },
    ]) });
    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: lines.join('\n'), jobDescription: 'Backend engineer' });
    expect(sandbox.exec).toHaveBeenCalledTimes(1);
    expect(result.annotations).toHaveLength(1);
    expect(adapter.turnCommand.mock.calls.map((call: any[]) => call[1]).some((prompt: string) => /REPAIR REQUIRED/.test(prompt))).toBe(false);
  });

  it('fails and does not charge when every turn returns only ungrounded quotes (JOB-177)', async () => {
    const lines = ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'];
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: reviewJson([{ id: 'bad', section: 'experience', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' }]) });
    await expect(agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText: lines.join('\n'), jobDescription: 'Backend engineer' }))
      .rejects.toThrow(/grounded comments/);
    expect(sandbox.exec).toHaveBeenCalledTimes(3);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(session.status).toBe('failed');
  });

  it('continues the same sandbox session when exact quote coverage needs repair', async () => {
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'bad', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' },
      ]) })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'one', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' },
        { id: 'two', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Name mechanism', quote: 'Reduced deployment time with automation' },
        { id: 'three', section: 'experience', severity: 'warning', message: 'Impact missing', fix: 'State outcome', quote: 'Documented production support workflows' },
      ]) });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1',
      resumeText: ['Built payment services for clients', 'Reduced deployment time with automation', 'Documented production support workflows'].join('\n'),
      jobDescription: 'Backend engineer',
    } as any);

    expect(sandbox.provision).toHaveBeenCalledTimes(1);
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(adapter.turnCommand.mock.calls[1][1]).toContain('REPAIR REQUIRED');
    expect(result.annotations).toHaveLength(3);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('computes ATS, match and AI-content scores from grounded review judgments (JOB-167)', async () => {
    const resumeText = [
      'Backend engineer building payment services in TypeScript and Node.js.',
      'Cut checkout latency 40% by caching tax lookups in Redis.',
      'Led the billing rewrite across three services.',
    ].join('\n');
    const jobDescription = [
      'Senior Backend Engineer',
      'Required: 5+ years building backend services in TypeScript or Node.js.',
      'Required: experience with Redis or another caching layer.',
      'Required: experience operating Kubernetes in production.',
      'Preferred: payments or billing domain experience.',
    ].join('\n');
    const annotations = resumeText.split('\n').map((quote, index) => ({
      id: `a${index}`, section: 'experience', severity: 'warning', message: 'Clarify impact', fix: 'Name the outcome', quote,
    }));
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
      atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [], annotations,
      scores: {
        atsDeductions: [
          { issue: 'Two-column layout splits experience from dates', points: 15 },
          { issue: 'Contact line only in the page header', quote: 'Backend engineer building payment services', points: 10 },
        ],
        requirements: [
          { requirement: '5+ years building backend services in TypeScript or Node.js', priority: 'required', status: 'met', evidence: 'Backend engineer building payment services in TypeScript and Node.js.' },
          { requirement: 'experience with Redis or another caching layer', priority: 'required', status: 'partial', evidence: 'caching tax lookups in Redis' },
          { requirement: 'experience operating Kubernetes in production', priority: 'required', status: 'missing' },
          { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'Led the billing rewrite across three services.' },
        ],
        aiContent: {
          likelihood: 55,
          passages: [{ quote: 'Led the billing rewrite across three services.', reason: 'Generic phrasing without a measurable result.' }],
        },
      },
    }) });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription,
      contentSignals: { sentenceLengthVariance: 0.42 },
    });

    expect(result.ats.score).toBe(75);
    expect(result.ats.deductions).toEqual([
      expect.objectContaining({ issue: 'Two-column layout splits experience from dates', points: 15 }),
      expect.objectContaining({ issue: 'Contact line only in the page header', points: 10 }),
    ]);
    expect(result.match.coverage).toBe(57);
    expect(result.match.matched).toEqual([
      '5+ years building backend services in TypeScript or Node.js',
      'experience with Redis or another caching layer',
      'payments or billing domain experience',
    ]);
    expect(result.match.missing).toEqual(['experience operating Kubernetes in production']);
    expect(result.match.requirements).toHaveLength(4);
    expect(result.aiContent).toEqual({
      score: 55,
      passages: [{ quote: 'Led the billing rewrite across three services.', reason: 'Generic phrasing without a measurable result.' }],
    });
    const files = adapter.bootstrap.mock.calls[0][0].contextFiles;
    expect(files.find((file: any) => file.path === 'AI_SIGNALS.json').contents).toBe(JSON.stringify({ sentenceLengthVariance: 0.42 }));
    const rules = files.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).not.toMatch(/Writing-style detection is outside this session/);
    expect(rules).toMatch(/scores schema/);
  });

  it('keeps the legacy ATS and match scores when the review carries no scores (JOB-167)', async () => {
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'TypeScript and AWS',
    });
    expect(result.ats.score).toBe(82);
    expect(result.match.coverage).toBe(67);
    expect(result.ats).not.toHaveProperty('deductions');
    expect(result.match).not.toHaveProperty('requirements');
    expect(result.aiContent).toBeUndefined();
  });

  it('keeps turn-1 scores when the annotation repair turn returns no scores (JOB-167)', async () => {
    const resumeText = [
      'Alex Chen',
      'Built payment services for clients',
      'Reduced deployment time with automation',
      'Documented production support workflows',
    ].join('\n');
    const jobDescription = [
      'Required: 5+ years building backend services in TypeScript or Node.js.',
      'Required: experience with Redis or another caching layer.',
      'Preferred: payments or billing domain experience.',
    ].join('\n');
    const requirements = [
      { requirement: '5+ years building backend services in TypeScript or Node.js', priority: 'required', status: 'missing' },
      { requirement: 'experience with Redis or another caching layer', priority: 'required', status: 'missing' },
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'missing' },
    ];
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [],
        annotations: [{ id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Text not in resume' }],
        extracted: {}, absentSections: [],
        scores: {
          atsDeductions: [{ issue: 'Two-column layout splits experience from dates', points: 15 }],
          requirements,
        },
      }) })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [],
        annotations: [
          { id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' },
          { id: '2', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Reduced deployment time with automation' },
          { id: '3', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Documented production support workflows' },
        ],
        extracted: {}, absentSections: [],
      }) });

    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription,
    });

    expect(result.ats.deductions).toEqual([expect.objectContaining({ issue: 'Two-column layout splits experience from dates', points: 15 })]);
    expect(result.ats.score).toBe(85);
    expect(result.match.requirements).toHaveLength(3);
    const repairPrompt = adapter.turnCommand.mock.calls.map((call: any[]) => call[1]).find((prompt: string) => /REPAIR REQUIRED/.test(prompt));
    expect(repairPrompt).toMatch(/plus extracted, absentSections and scores/);
  });

  it.each([
    ['an empty ATS deduction list is a later valid ATS score', { atsDeductions: [] }, 100],
    ['an empty scores object keeps turn-1 ATS', {}, 85],
    ['a scores array is ignored, keeping turn-1 ATS', [], 85],
  ])('merges repair-turn scores per sub-score when %s (JOB-167)', async (_label, repairScores, expectedAts) => {
    const resumeText = [
      'Alex Chen',
      'Built payment services for clients',
      'Reduced deployment time with automation',
      'Documented production support workflows',
    ].join('\n');
    const jobDescription = [
      'Required: 5+ years building backend services in TypeScript or Node.js.',
      'Required: experience with Redis or another caching layer.',
      'Preferred: payments or billing domain experience.',
    ].join('\n');
    const requirements = [
      { requirement: '5+ years building backend services in TypeScript or Node.js', priority: 'required', status: 'missing' },
      { requirement: 'experience with Redis or another caching layer', priority: 'required', status: 'missing' },
      { requirement: 'payments or billing domain experience', priority: 'preferred', status: 'met', evidence: 'Built payment services for clients' },
    ];
    const aiContent = { likelihood: 40, passages: [{ quote: 'Reduced deployment time with automation', reason: 'Generic phrasing.' }] };
    const thin = [{ id: '1', section: 'experience', severity: 'warning', message: 'Vague', fix: 'Clarify', quote: 'Built payment services for clients' }];
    const full = [
      ...thin,
      { id: '2', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Reduced deployment time with automation' },
      { id: '3', section: 'experience', severity: 'warning', message: 'Thin', fix: 'Clarify', quote: 'Documented production support workflows' },
    ];
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [],
        annotations: [{ ...thin[0], quote: 'Text not in resume' }], extracted: {}, absentSections: [],
        scores: { atsDeductions: [{ issue: 'Two-column layout splits experience from dates', points: 15 }], requirements, aiContent },
      }) })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
        atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [],
        annotations: full, extracted: {}, absentSections: [], scores: repairScores,
      }) });

    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription });

    expect(result.ats.score).toBe(expectedAts);
    expect(result.match.requirements).toHaveLength(3);
    expect(result.match.coverage).toBe(20);
    expect(result.aiContent).toEqual({ score: 40, passages: [{ quote: 'Reduced deployment time with automation', reason: 'Generic phrasing.' }] });
  });

  it('scrubs workspace filenames from ATS issues and AI passage reasons (JOB-167)', async () => {
    const resumeText = [
      'Backend engineer building payment services in TypeScript and Node.js.',
      'Cut checkout latency 40% by caching tax lookups in Redis.',
      'Led the billing rewrite across three services.',
    ].join('\n');
    const annotations = resumeText.split('\n').map((quote, index) => ({
      id: `a${index}`, section: 'experience', severity: 'warning', message: 'Clarify impact', fix: 'Name the outcome', quote,
    }));
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: JSON.stringify({
      atsExplanation: 'Readable.', matchExplanation: 'Partial.', matched: [], missing: [], annotations,
      scores: {
        atsDeductions: [{ issue: 'Contact details in ORIGINAL_RESUME.pdf header', points: 10 }],
        aiContent: {
          likelihood: 55,
          passages: [{ quote: 'Led the billing rewrite across three services.', reason: 'Matches the pattern in AI_SIGNALS.json.' }],
        },
      },
    }) });

    const result = await agent.review({ userId: 'user-1', resumeId: 'resume-1', resumeText, jobDescription: 'Senior Backend Engineer' });

    expect(result.ats.deductions).toEqual([expect.objectContaining({ issue: 'Contact details in the original résumé header' })]);
    expect(result.aiContent!.passages[0].reason).toBe('Matches the pattern in the writing signals.');
    expect(JSON.stringify(result)).not.toMatch(/ORIGINAL_RESUME|AI_SIGNALS/);
  });

  it('requires multi-word evidence and limits the shortest-quote rule to annotations (JOB-167)', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: 'not json' });
    await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'TypeScript and AWS',
    });
    const rules = adapter.bootstrap.mock.calls[0][0].contextFiles.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).toMatch(/requirements\[\]\.evidence and aiContent\.passages\[\]\.quote must each be a verbatim multi-word phrase from RESUME\.txt/);
    expect(rules).toMatch(/at least two words/);
    expect(rules).toMatch(/never a single skill name or single word/);
    expect(rules).toMatch(/For annotations, quote only the shortest consecutive source passage/);
    expect(rules).not.toMatch(/ Quote only the shortest consecutive source passage/);
  });

  it('tells the reviewer to use AI_SIGNALS, exact quotes and real-problem deductions (JOB-167)', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: 'not json' });
    await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'TypeScript and AWS', contentSignals: { sentenceLengthVariance: 0.42 },
    });

    const files = adapter.bootstrap.mock.calls[0][0].contextFiles;
    const rules = files.find((file: any) => file.path === 'AGENTS.md').contents;
    expect(rules).toMatch(/AI_SIGNALS\.json/);
    expect(rules).toMatch(/exact consecutive quotes copied from RESUME\.txt/);
    expect(rules).toMatch(/points of 1 or more/);
    const prompts = adapter.turnCommand.mock.calls.map((call: any[]) => call[1]);
    expect(prompts[0]).toMatch(/AI_SIGNALS\.json when present/);
    expect(prompts[1]).toMatch(/AI_SIGNALS\.json when present/);
    expect(prompts[1]).toMatch(/absentSections, and scores/);
  });

  it('saves the real execution error as failureDetail on a failed session', async () => {
    sandbox.provision.mockRejectedValueOnce(new Error('Agent Platform unreachable: fetch failed'));
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Backend engineer',
    } as any)).rejects.toThrow('Agent Platform unreachable: fetch failed');
    expect(session.status).toBe('failed');
    expect(session.failureDetail).toBe('Error: Agent Platform unreachable: fetch failed');
    expect(session.failureDetail.length).toBeLessThanOrEqual(500);
  });

  it('scrubs API keys from the saved failureDetail and truncates it to 500 chars', async () => {
    sandbox.provision.mockRejectedValueOnce(new Error(`sk-abcdefghijklmnop ${'x'.repeat(600)}`));
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services', jobDescription: 'Backend engineer',
    } as any)).rejects.toThrow('sk-abcdefghijklmnop');
    expect(session.failureDetail).toHaveLength(500);
    expect(session.failureDetail).toContain('sk-[redacted]');
    expect(session.failureDetail).not.toContain('sk-abcdefghijklmnop');
  });

  it('records a review timeout by exit code without saving the raw harness output (JOB-161)', async () => {
    sandbox.exec.mockResolvedValue({ exitCode: 124, stderr: 'Command timed out after 240 seconds.', stdout: 'Jane Candidate jane@example.com built payments' });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Backend engineer',
    } as any)).rejects.toThrow('ATS review session failed.');
    expect(session.failureReason).toBe('HARNESS_EXECUTION_FAILED');
    expect(session.failureDetail).toContain('exited 124 (timed out)');
    expect(session.failureDetail).not.toContain('jane@example.com');
    expect(session.failureDetail).not.toContain('Jane Candidate');
  });

  it('does not deduct a credit when the session returns invalid review output', async () => {
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: 'not json' });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Resume text', jobDescription: 'Job',
    } as any)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(session.failureReason).toBe('INVALID_REVIEW_JSON');
    expect(sandbox.destroy).toHaveBeenCalled();
  });

  it('repairs malformed JSON in the same session before completing and charging once', async () => {
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '{"annotations": [' })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: `Here is the review:\n\x60\x60\x60json\n${reviewJson([
        { id: 'one', section: 'experience', severity: 'warning', message: 'Thin result', fix: 'Name the outcome', quote: 'Built payment services for clients' },
      ])}\n\x60\x60\x60` });
    const result = await agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients', jobDescription: 'Backend engineer',
    });
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(adapter.turnCommand.mock.calls[1][1]).toContain('JSON');
    expect(result.annotations).toHaveLength(1);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('does not count a quoted annotation without an actionable fix as a completed comment', async () => {
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: reviewJson([
      { id: 'one', section: 'experience', severity: 'warning', message: 'Thin result', fix: '', quote: 'Built payment services for clients' },
    ]) });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    })).rejects.toThrow(/grounded comments/);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('caps all JSON and quote-repair turns at three model calls total', async () => {
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '{"annotations": [' })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'bad', section: 'experience', severity: 'warning', message: 'Thin result', fix: 'Name outcome', quote: 'Not in the resume' },
      ]) })
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: '{"annotations": [' });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sandbox.exec.mock.calls.length).toBeLessThanOrEqual(3);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('honors the configured review-turn cap across repair types', async () => {
    const previous = process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS;
    process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS = '2';
    sandbox.exec
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '{"annotations": [' })
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: reviewJson([
        { id: 'bad', section: 'experience', severity: 'warning', message: 'Thin result', fix: 'Name outcome', quote: 'Not in the resume' },
      ]) });
    try {
      await expect(agent.review({
        userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
        jobDescription: 'Backend engineer',
      })).rejects.toThrow(/2-turn retry limit/);
      expect(sandbox.exec).toHaveBeenCalledTimes(2);
      expect(session.failureReason).toBe('REVIEW_RETRY_LIMIT_EXHAUSTED');
      expect(quota.consumeCredit).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS;
      else process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS = previous;
    }
  });

  it('rejects an invalid retry setting before provisioning or charging', async () => {
    const previous = process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS;
    process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS = 'unlimited';
    try {
      await expect(agent.review({
        userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
        jobDescription: 'Backend engineer',
      })).rejects.toThrow(/Invalid ATS retry configuration/);
      expect(sessionModel.create).not.toHaveBeenCalled();
      expect(quota.consumeCredit).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS;
      else process.env.CANDIDATE_ATS_MAX_REVIEW_TURNS = previous;
    }
  });

  it('reports an empty harness result as missing review rather than invalid JSON', async () => {
    adapter.parseOutput.mockReturnValue({ activities: [] });
    sandbox.exec.mockResolvedValue({ exitCode: 0, stderr: '', stdout: '{"type":"result","result":""}' });
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Built payment services for clients',
      jobDescription: 'Backend engineer',
    })).rejects.toThrow(/returned no review/);
    expect(quota.consumeCredit).not.toHaveBeenCalled();
  });

  it('does not provision a session when the measured credit balance is exhausted', async () => {
    budget.withCandidateLease.mockRejectedValueOnce(new Error('AI credits exhausted'));
    await expect(agent.review({
      userId: 'user-1', resumeId: 'resume-1', resumeText: 'Resume', jobDescription: 'Job',
    } as any)).rejects.toThrow('AI credits exhausted');
    expect(sessionModel.create).toHaveBeenCalled();
    expect(sandbox.provision).not.toHaveBeenCalled();
  });
});
