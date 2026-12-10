import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ResumeHarnessService } from '../resume-harness.service';
import { ModelAliasService } from '../model-alias.service';
import { CandidateContextService } from '../candidate-context.service';
import { ContextFilesService } from '../context-files.service';
import { ResumeTemplateService } from '../resume-template.service';
import { HarnessRegistry } from '../harness/harness.registry';
import { SandboxService } from '../sandbox/sandbox.service';
import { LatexService } from '../latex/latex.service';
import { ResumeHarnessSession } from '../schemas/resume-harness-session.schema';
import { LITELLM_TAG_HEADER } from '../harness/harness.types';
import { StorageService } from '../../storage/storage.service';
import { JobDescriptionResolverService } from '../job-description-resolver.service';
import { AiBudgetService } from '../../ai-budget/ai-budget.service';
import { AiBudgetPolicyService } from '../../ai-budget/ai-budget-policy.service';

/**
 * A minimally realistic résumé.
 *
 * A one-word fixture used to be enough here, but the content guard now rejects a document
 * with no prose and no candidate name — correctly, since that is the bug it
 * exists to catch. Fixtures have to look like the thing being tested.
 */
const resumeDoc = (marker: string) =>
  [
    '\\documentclass{article}',
    '\\begin{document}',
    '{\\Huge Jordan Reyes}',
    'Senior Backend Engineer, jordan@example.com',
    'Staff Engineer at Stripe, 2019 to 2024.',
    'Cut payment retry latency across the EU corridor. ' + marker,
    '\\end{document}',
  ].join('\n');

/** The text view of a candidate's Word file, one paragraph per line. */
const wordSource = (marker: string) =>
  [
    '# Word résumé text. Edit only what the instruction asks for.',
    'p1 (heading): [[1]]Jordan Reyes',
    'p2 (line): [[1]]Senior Backend Engineer, jordan@example.com',
    'p3 (heading): [[1]]Experience',
    'p4 (bullet): [[1]]Staff Engineer at Stripe[[tab]][[2]]2019 – 2024',
    'p5 (bullet): [[1]]Cut payment retry latency across the EU corridor. ' + marker,
    'p6 (bullet): [[1]]Led the ledger migration[[tab]][[2]]2022',
    'p7 (bullet): [[1]]Mentored three engineers',
  ].join('\n');

const WORD_UPLOAD = { filename: 'cv.docx', bytes: Buffer.from('UPLOAD') };
const DOCX_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const ALIAS = {
  alias: 'anthropic/claude-sonnet-4-5/high',
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  effort: 'high',
  label: 'Sonnet 4.5 - high effort',
};

const LUNA_ALIAS = {
  alias: 'openai/gpt-5.6-luna/high',
  provider: 'openai',
  model: 'gpt-5.6-luna',
  effort: 'high',
  label: 'GPT-5.6 Luna · high',
};

const CODEX_ALIAS = {
  alias: 'openai/gpt-5.1-codex/high',
  provider: 'openai',
  model: 'gpt-5.1-codex',
  effort: 'high',
  label: 'GPT-5.1 Codex · high',
};

const OPENCODE_ALIAS = {
  alias: 'bedrock/qwen3-coder-next/low',
  provider: 'bedrock',
  model: 'qwen3-coder-next',
  effort: 'low',
  label: 'Qwen3 Coder Next · low',
};

describe('ResumeHarnessService', () => {
  let service: ResumeHarnessService;

  /** Minimal mongoose stand-in: documents are plain objects with save(). */
  let store: any[];
  let boxSeq: number;
  const createSession = async (doc: any) => {
    const saved = {
      ...doc,
      _id: `sess-${store.length + 1}`,
      createdAt: doc.createdAt || new Date(),
      save: jest.fn(async function (this: any) {
        return this;
      }),
    };
    store.push(saved);
    return saved;
  };
  const sessionModel: any = {
    create: jest.fn(createSession),
    find: jest.fn((q: any) => ({
      exec: async () =>
        store.filter((d) => {
          if (q.userId != null && String(d.userId) !== String(q.userId)) {
            return false;
          }
          if (q.status != null && d.status !== q.status) return false;
          if (q.createdAt?.$lt && !(d.createdAt < q.createdAt.$lt))
            return false;
          if (q.updatedAt?.$lt && !(d.updatedAt < q.updatedAt.$lt))
            return false;
          return true;
        }),
    })),
    findOne: jest.fn((q: any) => ({
      exec: async () =>
        store.find(
          (d) =>
            String(d._id) === String(q._id) &&
            String(d.userId) === String(q.userId),
        ) || null,
    })),
    updateOne: jest.fn((q: any, update: any) => ({
      exec: async () => {
        const found = store.find(
          (d) =>
            String(d._id) === String(q._id) &&
            String(d.userId) === String(q.userId),
        );
        if (found) {
          Object.assign(found, update.$set || {});
          for (const key of Object.keys(update.$unset || {})) delete found[key];
        }
        return { acknowledged: true, modifiedCount: found ? 1 : 0 };
      },
    })),
    deleteOne: jest.fn((q: any) => ({
      exec: async () => {
        const before = store.length;
        store = store.filter(
          (d) =>
            !(
              String(d._id) === String(q._id) &&
              String(d.userId) === String(q.userId)
            ),
        );
        return { acknowledged: true, deletedCount: before - store.length };
      },
    })),
  };

  const sandbox: any = {
    isAvailable: jest.fn(async () => true),
    provision: jest.fn(async () => ({ sandboxId: `sbx-${++boxSeq}` })),
    writeFiles: jest.fn(async () => undefined),
    readFile: jest.fn(async () => resumeDoc('base')),
    exec: jest.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' })),
    execStream: jest.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' })),
    destroy: jest.fn(async () => undefined),
  };

  const latex: any = {
    compile: jest.fn(async () => ({
      ok: true, log: '', pdfBase64: 'JVBER', docxBase64: 'UEsDBA==',
    })),
    openOriginal: jest.fn(async () => ({
      base: Buffer.from('DOCX-BASE'),
      source: wordSource('original'),
    })),
  };
  const storage: any = {
    put: jest.fn(async () => ({})),
    getBuffer: jest.fn(async (key: string) =>
      key.endsWith('base.docx')
        ? Buffer.from('DOCX-BASE')
        : key.endsWith('.docx')
          ? Buffer.from('DOCX-BUILT')
          : Buffer.from('%PDF'),
    ),
    delete: jest.fn(async () => undefined),
  };

  const modelAlias: any = {
    resolveForUser: jest.fn(async () => ALIAS),
    resolveSelectionForUser: jest.fn(async () => LUNA_ALIAS),
    listForUser: jest.fn(async () => [ALIAS]),
    capabilitiesForUser: jest.fn(async () => []),
    tierFor: jest.fn(async () => 'FREE'),
  };

  const budgetSnapshot = {
    unit: 'credits', tier: 'FREE', limit: 50, spent: 10, remaining: 40,
    periodStart: '2026-09-01T00:00:00.000Z',
    periodEnd: '2026-10-01T00:00:00.000Z',
    resetAt: '2026-10-01T00:00:00.000Z', status: 'healthy',
    lastRefreshedAt: '2026-09-21T12:00:00.000Z',
  };
  const candidateAccess = {
    apiKey: 'sk-candidate-u1', keyId: 'key-u1',
    keyAlias: 'candidate:u1', snapshot: budgetSnapshot,
  };
  const aiBudget: any = {
    statusCandidate: jest.fn(async () => budgetSnapshot),
    ensureCandidateAccess: jest.fn(async () => candidateAccess),
    withCandidateLease: jest.fn(async (_userId, _service, _attribution, run) =>
      run(candidateAccess, [
        'ownerType=candidate', 'ownerId=u1', 'usageContext=resume_agent_turn',
        'harness=codex', 'modelAlias=openai/gpt-5.6-luna/high',
        'model=gpt-5.6-luna', 'effort=high', 'sessionId=sess-1',
        'logicalRunId=run-1',
      ]),
    ),
  };
  const aiBudgetPolicy: any = {
    estimate: jest.fn(() => ({
      kind: 'range', minUsd: 0.005, maxUsd: 0.12,
      label: '$0.005-$0.12 estimated',
    })),
  };

  const candidateContext: any = {
    build: jest.fn(async () => ({
      markdown: [
        '# Candidate facts',
        '',
        '## Identity',
        '',
        '- Name: Jordan Reyes',
        '',
        '## Experience',
        '',
        '### Staff Engineer — Stripe',
        '2019 – 2024',
      ].join('\n'),
      missing: [],
      hasEnoughToGenerate: true,
      summary: { name: 'Jordan Reyes', roles: [] },
    })),
  };

  const jobDescriptions: any = {
    resolve: jest.fn(async () => ({
      description:
        'Platform Engineer\n\nBuild Kubernetes platforms with Terraform.',
      finalUrl: 'https://jobs.example.com/platform-engineer',
    })),
  };

  /**
   * A single-template catalogue.
   *
   * This suite is about the session flow rather than the look, so the stub is
   * the smallest thing that satisfies the contract. Template selection and
   * vibe changes have their own suite in `resume-harness-look.service.spec.ts`.
   */
  const templates: any = {
    list: jest.fn(async () => []),
    resolve: jest.fn(async () => ({
      template: {
        key: 'classic-serif',
        name: 'Classic Serif',
        description: 'Traditional.',
        skeleton: '% skeleton',
        constraints: [],
        knobs: [],
      },
      vibe: {},
    })),
    condition: jest.fn((template: any) => ({
      key: template.key,
      name: template.name,
      description: template.description,
      skeleton: template.skeleton,
      constraints: [],
      look: [],
    })),
  };

  beforeEach(async () => {
    store = [];
    boxSeq = 0;
    jest.clearAllMocks();
    sessionModel.create.mockReset().mockImplementation(createSession);
    sandbox.provision.mockReset().mockImplementation(async () => ({
      sandboxId: `sbx-${++boxSeq}`,
    }));
    sandbox.destroy.mockReset().mockResolvedValue(undefined);
    sandbox.execStream.mockReset().mockResolvedValue({
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
    });
    aiBudget.ensureCandidateAccess.mockReset().mockResolvedValue(candidateAccess);
    aiBudget.withCandidateLease.mockClear();
    aiBudget.statusCandidate.mockClear();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResumeHarnessService,
        ContextFilesService,
        HarnessRegistry,
        {
          provide: getModelToken(ResumeHarnessSession.name),
          useValue: sessionModel,
        },
        { provide: SandboxService, useValue: sandbox },
        { provide: LatexService, useValue: latex },
        { provide: StorageService, useValue: storage },
        { provide: ModelAliasService, useValue: modelAlias },
        { provide: CandidateContextService, useValue: candidateContext },
        { provide: ResumeTemplateService, useValue: templates },
        { provide: JobDescriptionResolverService, useValue: jobDescriptions },
        { provide: AiBudgetService, useValue: aiBudget },
        { provide: AiBudgetPolicyService, useValue: aiBudgetPolicy },
      ],
    }).compile();

    service = module.get(ResumeHarnessService);
  });

  const aliasForHarness = (harness: string) =>
    harness === 'codex'
      ? CODEX_ALIAS
      : harness === 'opencode'
        ? OPENCODE_ALIAS
        : ALIAS;

  const startWith = (
    target: ResumeHarnessService,
    userId: string,
    harness: string,
    input: Record<string, unknown> = {},
  ) => {
    const selected = aliasForHarness(harness);
    modelAlias.resolveSelectionForUser.mockResolvedValueOnce(selected);
    return target.startSession(userId, {
      model: selected.model,
      effort: selected.effort,
      ...input,
    } as any);
  };

  const start = (harness: any = 'claude-code', input = {}) =>
    startWith(service, 'u1', harness, input);

  it('preflights before provisioning and injects only the candidate virtual key', async () => {
    const oldShared = process.env.RESUME_HARNESS_LITELLM_KEY;
    process.env.RESUME_HARNESS_LITELLM_KEY = 'sk-shared-must-not-be-used';
    try {
      await start('codex');
      expect(aiBudget.ensureCandidateAccess).toHaveBeenCalledWith('u1');
      expect(aiBudget.ensureCandidateAccess.mock.invocationCallOrder[0]).toBeLessThan(
        sandbox.provision.mock.invocationCallOrder[0],
      );
      const { env } = sandbox.provision.mock.calls[0][0];
      expect(env.OPENAI_API_KEY).toBe(candidateAccess.apiKey);
      expect(env.JOBOCATE_LITELLM_API_KEY).toBe(candidateAccess.apiKey);
      expect(JSON.stringify(env)).not.toContain('sk-shared-must-not-be-used');
    } finally {
      if (oldShared === undefined) delete process.env.RESUME_HARNESS_LITELLM_KEY;
      else process.env.RESUME_HARNESS_LITELLM_KEY = oldShared;
    }
  });

  it('reports budget and adds a per-effort estimate without exposing aliases', async () => {
    modelAlias.capabilitiesForUser.mockResolvedValueOnce([{
      model: LUNA_ALIAS.model, label: 'GPT-5.6 Luna', efforts: ['high'],
    }]);
    modelAlias.listForUser.mockResolvedValueOnce([LUNA_ALIAS]);

    await expect(service.budget('u1')).resolves.toEqual(budgetSnapshot);
    const result = await service.options('u1');
    expect(result.models).toEqual([{
      model: LUNA_ALIAS.model,
      label: 'GPT-5.6 Luna',
      efforts: ['high'],
      estimates: {
        high: {
          kind: 'range', minUsd: 0.005, maxUsd: 0.12,
          label: '$0.005-$0.12 estimated',
        },
      },
    }]);
    expect(JSON.stringify(result.models)).not.toContain(LUNA_ALIAS.alias);
  });

  it('runs ordinary and streaming model turns inside candidate leases', async () => {
    const session = await start('codex');
    sandbox.readFile.mockResolvedValue(resumeDoc('changed'));

    await service.runTurn('u1', session.id, { instruction: 'build it' });
    await service.runTurnStreaming(
      'u1', session.id, { instruction: 'tighten it' }, jest.fn(),
    );

    expect(aiBudget.withCandidateLease).toHaveBeenNthCalledWith(
      1, 'u1', 'resume_agent_turn',
      expect.objectContaining({
        harness: 'codex', alias: CODEX_ALIAS.alias, model: CODEX_ALIAS.model,
        effort: CODEX_ALIAS.effort, sessionId: session.id,
        runId: expect.any(String),
      }),
      expect.any(Function),
    );
    expect(aiBudget.withCandidateLease).toHaveBeenNthCalledWith(
      2, 'u1', 'resume_agent_turn', expect.any(Object), expect.any(Function),
    );
    expect(JSON.stringify(sandbox.writeFiles.mock.calls)).toContain(
      'usageContext=resume_agent_turn',
    );
    expect(sandbox.exec.mock.calls[0][2].env.OPENAI_API_KEY).toBe(
      candidateAccess.apiKey,
    );
  });

  it('writes a compared résumé in place of the account profile', async () => {
    const session = await start('claude-code', {
      candidateFacts: [
        '# Candidate facts',
        '',
        '- Name: Alex Chen',
        '',
        '## Experience',
        '',
        '### Engineer — Example Co (Toronto)',
      ].join('\n'),
    });

    const saved = store.find((row) => row._id === session.id);
    expect(saved.candidateName).toBe('Alex Chen');
    expect(saved.candidateMarkdown).toContain('Example Co');
    expect(saved.candidateMarkdown).not.toContain('Stripe');
  });

  it('persists Luna selection and routes its sandbox through Codex', async () => {
    modelAlias.resolveSelectionForUser.mockResolvedValueOnce(LUNA_ALIAS);
    const session = await service.startSession('u1', {
      model: 'gpt-5.6-luna',
      effort: 'high',
    } as any);

    expect(modelAlias.resolveSelectionForUser).toHaveBeenCalledWith(
      'u1',
      'gpt-5.6-luna',
      'high',
    );
    expect(session).toMatchObject({
      model: 'gpt-5.6-luna',
      effort: 'high',
    });
    expect(session).not.toHaveProperty('harness');
    expect(session).not.toHaveProperty('provider');
    expect(session).not.toHaveProperty('alias');
    expect(store[0]).toMatchObject({
      harness: 'codex',
      provider: 'openai',
      model: 'gpt-5.6-luna',
      effort: 'high',
      alias: 'openai/gpt-5.6-luna/high',
    });
    expect(sandbox.provision).toHaveBeenCalledWith(
      expect.objectContaining({ harness: 'codex' }),
    );
  });

  it('prefers pasted job text and does not fetch the supplied job URL', async () => {
    const session = await start('codex', {
      jobUrl: 'https://jobs.example.com/platform-engineer',
      jobDescription: 'Pasted role requirements',
    });

    expect(jobDescriptions.resolve).not.toHaveBeenCalled();
    expect(session).toMatchObject({
      jobUrl: 'https://jobs.example.com/platform-engineer',
      jobDescription: 'Pasted role requirements',
    });
  });

  it('extracts job text from a URL without blocking session creation', async () => {
    const session = await start('codex', {
      jobUrl: 'https://jobs.example.com/platform-engineer',
    });

    expect(jobDescriptions.resolve).toHaveBeenCalledWith(
      'https://jobs.example.com/platform-engineer',
    );
    expect(session).toMatchObject({
      jobUrl: 'https://jobs.example.com/platform-engineer',
      jobDescription:
        'Platform Engineer\n\nBuild Kubernetes platforms with Terraform.',
    });
    expect(session.jobContextWarning).toBeUndefined();
  });

  it('starts normally and exposes one warning when URL extraction fails', async () => {
    jobDescriptions.resolve.mockResolvedValueOnce({
      finalUrl: 'https://jobs.example.com/protected',
      warning: 'We could not read that job URL. Paste the description.',
    });

    const session = await start('codex', {
      jobUrl: 'https://jobs.example.com/protected',
    });

    expect(session.status).toBe('active');
    expect(session.jobDescription).toBeUndefined();
    expect(session.jobContextWarning).toBe(
      'We could not read that job URL. Paste the description.',
    );
  });

  const writtenPage = () =>
    sandbox.writeFiles.mock.calls
      .flatMap((call: any[]) => call[1] || [])
      .filter((file: { path?: string }) => file?.path === 'FETCHED_PAGE.md')
      .at(-1)?.contents as string;

  it('fetches a page named in a later turn and leaves the saved job alone', async () => {
    jobDescriptions.resolve.mockResolvedValueOnce({
      description: 'Role brief from the named page.',
      finalUrl: 'https://jobs.example.com/new-role',
    });
    const session = await start('codex', {
      jobDescription: 'Pasted role requirements',
    });

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Tailor the summary using https://jobs.example.com/new-role.',
    });

    expect(jobDescriptions.resolve).toHaveBeenCalledTimes(1);
    expect(jobDescriptions.resolve).toHaveBeenCalledWith(
      'https://jobs.example.com/new-role',
    );
    expect(store[0].jobDescription).toBe('Pasted role requirements');
    expect(writtenPage()).toContain('https://jobs.example.com/new-role');
    expect(writtenPage()).toContain('Role brief from the named page.');
    expect(JSON.stringify(sandbox.exec.mock.calls[0])).toContain('FETCHED_PAGE.md');
    expect(result.fetchedPageWarning).toBeUndefined();
  });

  it('keeps an earlier page when a later turn names a different URL', async () => {
    jobDescriptions.resolve
      .mockResolvedValueOnce({ description: 'First page body.' })
      .mockResolvedValueOnce({ description: 'Second page body.' });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/first',
    });
    await service.runTurn('u1', session.id, {
      instruction: 'Also read https://jobs.example.com/second',
    });

    const page = writtenPage();
    expect(page).toContain('https://jobs.example.com/first');
    expect(page).toContain('First page body.');
    expect(page).toContain('https://jobs.example.com/second (latest — wins on conflict)');
    expect(page).toContain('Second page body.');
  });

  it('replaces a stored page with a fresh extract and drops the old body', async () => {
    jobDescriptions.resolve
      .mockResolvedValueOnce({ description: 'OLD BODY' })
      .mockResolvedValueOnce({ description: 'NEW BODY' });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/new-role',
    });
    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/new-role again',
    });

    expect(jobDescriptions.resolve).toHaveBeenCalledTimes(2);
    expect(writtenPage()).toContain('NEW BODY');
    expect(writtenPage()).not.toContain('OLD BODY');
  });

  it('drops a stored page when the user retracts that URL', async () => {
    jobDescriptions.resolve.mockResolvedValueOnce({
      description: 'Page that should disappear.',
    });
    const session = await start('codex');
    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/new-role',
    });
    jobDescriptions.resolve.mockClear();

    await service.runTurn('u1', session.id, {
      instruction: 'Ignore https://jobs.example.com/new-role',
    });

    expect(jobDescriptions.resolve).not.toHaveBeenCalled();
    expect(writtenPage()).not.toContain('jobs.example.com/new-role');
    expect(writtenPage()).toMatch(/No page has been fetched/i);
  });

  it('drops the oldest page when a 102nd URL arrives', async () => {
    const paths = Array.from({ length: 102 }, (_, index) => String(index + 1).padStart(3, '0'));
    for (const path of paths) {
      jobDescriptions.resolve.mockResolvedValueOnce({ description: `BODY-${path}` });
    }
    const session = await start('codex');
    for (const path of paths) {
      await service.runTurn('u1', session.id, {
        instruction: `Read https://jobs.example.com/${path}`,
      });
    }

    const page = writtenPage();
    expect(page).not.toContain('BODY-001');
    expect(page).not.toContain('jobs.example.com/001');
    expect(page).toContain('BODY-002');
    expect(page).toContain('BODY-102');
    expect(page).toContain('https://jobs.example.com/102 (latest — wins on conflict)');
  });

  it('reads same-host links once and does not follow links on those pages', async () => {
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return {
          description: 'Named body.',
          links: [
            'https://jobs.example.com/about',
            'https://jobs.example.com/team',
          ],
        };
      }
      if (url.endsWith('/about')) {
        return {
          description: 'About body.',
          links: ['https://jobs.example.com/should-not-follow'],
        };
      }
      if (url.endsWith('/team')) return { description: 'Team body.' };
      throw new Error(`unexpected fetch ${url}`);
    });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });

    const called = jobDescriptions.resolve.mock.calls.map((call: any[]) => call[0]);
    expect(called).toEqual([
      'https://jobs.example.com/named',
      'https://jobs.example.com/about',
      'https://jobs.example.com/team',
    ]);
    const page = writtenPage();
    expect(page).toContain('About body.');
    expect(page).toContain('Team body.');
    expect(page).toContain('https://jobs.example.com/named (latest — wins on conflict)');
    expect(page.indexOf('About body.')).toBeLessThan(page.indexOf('Named body.'));
  });

  it('keeps the named page when a linked page cannot be read', async () => {
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return {
          description: 'Named body.',
          links: ['https://jobs.example.com/missing', 'https://jobs.example.com/about'],
        };
      }
      if (url.endsWith('/missing')) return { warning: 'We could not read that page.' };
      if (url.endsWith('/about')) return { description: 'About body.' };
      throw new Error(`unexpected fetch ${url}`);
    });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });

    const page = writtenPage();
    expect(page).toContain('Named body.');
    expect(page).toContain('About body.');
    expect(page).not.toContain('jobs.example.com/missing');
  });

  it('drops linked pages when the user retracts the named URL', async () => {
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return {
          description: 'Named body.',
          links: ['https://jobs.example.com/about'],
        };
      }
      if (url.endsWith('/about')) return { description: 'About body.' };
      throw new Error(`unexpected fetch ${url}`);
    });
    const session = await start('codex');
    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });
    jobDescriptions.resolve.mockReset();

    await service.runTurn('u1', session.id, {
      instruction: 'Ignore https://jobs.example.com/named',
    });

    expect(jobDescriptions.resolve).not.toHaveBeenCalled();
    expect(writtenPage()).not.toContain('Named body.');
    expect(writtenPage()).not.toContain('About body.');
    expect(writtenPage()).toMatch(/No page has been fetched/i);
  });

  it('stores only the first 8000 characters of a linked page', async () => {
    const long = 'x'.repeat(9000);
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return { description: 'Named body.', links: ['https://jobs.example.com/about'] };
      }
      if (url.endsWith('/about')) return { description: long };
      throw new Error(`unexpected fetch ${url}`);
    });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });

    expect(writtenPage()).toContain('x'.repeat(8000));
    expect(writtenPage()).not.toContain('x'.repeat(8001));
  });

  it('keeps the named page last when it has links but no readable text', async () => {
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return { links: ['https://jobs.example.com/about'] };
      }
      if (url.endsWith('/about')) return { description: 'About body.' };
      throw new Error(`unexpected fetch ${url}`);
    });
    const session = await start('codex');

    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });

    const page = writtenPage();
    expect(page.indexOf('About body.')).toBeLessThan(page.indexOf('no readable text'));
    expect(page).toContain('https://jobs.example.com/named (latest — wins on conflict)');
  });

  it('stops reading linked pages once the saved text reaches its limit', async () => {
    const urls = Array.from({ length: 20 }, (_, index) => `https://jobs.example.com/item-${index}`);
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) return { description: 'Named body.', links: urls };
      return { description: 'y'.repeat(8000) };
    });
    const session = await start('codex');

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named',
    });

    const called = jobDescriptions.resolve.mock.calls.map((call: any[]) => call[0]);
    expect(called).not.toContain('https://jobs.example.com/item-16');
    expect(writtenPage()).toContain('Named body.');
    expect(writtenPage()).toMatch(/saved text reached its limit/i);
    expect(result.fetchedPageWarning).toMatch(/saved text reached its limit/i);
  });

  it('warns when the named page links to more pages than are read', async () => {
    jobDescriptions.resolve.mockImplementation(async (url: string) => {
      if (url.endsWith('/named')) {
        return {
          description: 'Named body.',
          links: [
            'https://jobs.example.com/one',
            'https://jobs.example.com/two',
            'https://jobs.example.com/three',
            'https://jobs.example.com/four',
          ],
          linksTruncated: true,
        };
      }
      return { description: `Body ${url}` };
    });
    const session = await start('codex');

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/named and https://jobs.example.com/other',
    });

    expect(result.fetchedPageWarning).toBe(
      'Only the first link in that message was read. Read the link you named and 100 pages it links to on the same site.',
    );
    expect(jobDescriptions.resolve).not.toHaveBeenCalledWith('https://jobs.example.com/other');
  });

  it('keeps the previous page body when a refresh cannot be read', async () => {
    jobDescriptions.resolve
      .mockResolvedValueOnce({ description: 'GOOD BODY' })
      .mockResolvedValueOnce({
        warning: 'We could not read that page.',
      });
    const session = await start('codex');
    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/new-role',
    });

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/new-role again',
    });

    expect(result.fetchedPageWarning).toBe('We could not read that page.');
    expect(writtenPage()).toContain('GOOD BODY');
    expect(sandbox.exec).toHaveBeenCalled();
  });

  it('rewrites the stored pages when a turn names no URL', async () => {
    jobDescriptions.resolve.mockResolvedValueOnce({ description: 'KEPT BODY' });
    const session = await start('codex');
    await service.runTurn('u1', session.id, {
      instruction: 'Read https://jobs.example.com/kept',
    });
    jobDescriptions.resolve.mockClear();
    sandbox.writeFiles.mockClear();

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Shorten the summary.',
    });

    expect(jobDescriptions.resolve).not.toHaveBeenCalled();
    expect(writtenPage()).toContain('KEPT BODY');
    expect(result.fetchedPageWarning).toBeUndefined();
  });

  it('reads only the first new URL in one message', async () => {
    jobDescriptions.resolve.mockResolvedValueOnce({ description: 'First only.' });
    const session = await start('codex');

    const result = await service.runTurn('u1', session.id, {
      instruction:
        'Read https://jobs.example.com/one and https://jobs.example.com/two',
    });

    expect(jobDescriptions.resolve).toHaveBeenCalledTimes(1);
    expect(jobDescriptions.resolve).toHaveBeenCalledWith(
      'https://jobs.example.com/one',
    );
    expect(writtenPage()).toContain('jobs.example.com/one');
    expect(writtenPage()).not.toContain('jobs.example.com/two');
    expect(result.fetchedPageWarning).toMatch(/first link/i);
  });

  it('does not fetch the job URL already saved on the session', async () => {
    const session = await start('codex', {
      jobUrl: 'https://jobs.example.com/platform-engineer',
    });
    jobDescriptions.resolve.mockClear();

    await service.runTurn('u1', session.id, {
      instruction:
        'Use https://jobs.example.com/platform-engineer for the summary.',
    });

    expect(jobDescriptions.resolve).not.toHaveBeenCalled();
  });

  it('provisions exactly one sandbox per session and binds it to the session', async () => {
    const a = await start();
    const b = await start('codex');

    expect(sandbox.provision).toHaveBeenCalledTimes(2);
    expect(a.sandboxId).toBeTruthy();
    expect(a.id).not.toEqual(b.id);
    // Two sessions never share a sandbox.
    expect(sandbox.provision.mock.calls[0][0].sessionId).not.toEqual(
      sandbox.provision.mock.calls[1][0].sessionId,
    );
  });

  it('replaces the previous live sandbox when the same user starts again', async () => {
    const a = await start();
    const b = await start('codex');

    expect(sandbox.destroy).toHaveBeenCalledWith(a.sandboxId);
    expect(store.find((s) => String(s._id) === a.id).status).toBe('ended');
    expect(b.status).toBe('active');
    expect(a.sandboxId).not.toBe(b.sandboxId);
    expect(sandbox.provision).toHaveBeenCalledTimes(2);
  });

  it('serializes concurrent starts so one user has only one live sandbox', async () => {
    const createSession = sessionModel.create.getMockImplementation();
    let releaseFirstCreate!: () => void;
    const firstCreateEntered = new Promise<void>((resolveEntered) => {
      sessionModel.create.mockImplementationOnce(async (doc: any) => {
        await new Promise<void>((resolveCreate) => {
          releaseFirstCreate = resolveCreate;
          resolveEntered();
        });
        return createSession!(doc);
      });
    });

    const firstPromise = start('claude-code');
    await firstCreateEntered;
    const secondPromise = start('codex');

    // Let the second request reach the unprotected create path before allowing
    // the first request to persist. Without per-user serialization, both
    // requests observe an empty active-session set and both remain live.
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseFirstCreate();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    const live = store.filter((session) => session.status === 'active');

    expect(live).toHaveLength(1);
    expect(String(live[0]._id)).toBe(second.id);
    expect(
      store.find((session) => String(session._id) === first.id).status,
    ).toBe('ended');
    expect(sandbox.destroy).toHaveBeenCalledWith(first.sandboxId);
  });

  it('does not leak a sandbox when starts race across service instances', async () => {
    const originalCreate = sessionModel.create.getMockImplementation();
    sessionModel.create.mockImplementation(async (doc: any) => {
      const live = store.find(
        (item) =>
          String(item.userId) === String(doc.userId) &&
          ['provisioning', 'active'].includes(item.status),
      );
      if (live && ['provisioning', 'active'].includes(doc.status)) {
        const duplicate: any = new Error('duplicate live session');
        duplicate.code = 11000;
        throw duplicate;
      }
      return originalCreate!(doc);
    });

    const other = new ResumeHarnessService(
      sessionModel,
      modelAlias,
      candidateContext,
      (service as any).contextFiles,
      templates,
      (service as any).registry,
      sandbox,
      latex,
      storage,
      aiBudget,
      aiBudgetPolicy,
    );

    let firstProvisionEnteredResolve!: () => void;
    let releaseFirstProvision!: () => void;
    const firstProvisionEntered = new Promise<void>((resolve) => {
      firstProvisionEnteredResolve = resolve;
    });
    const liveBoxes = new Set<string>();
    sandbox.provision
      .mockImplementationOnce(async () => {
        firstProvisionEnteredResolve();
        await new Promise<void>((resolve) => {
          releaseFirstProvision = resolve;
        });
        liveBoxes.add('sbx-first');
        return { sandboxId: 'sbx-first' };
      })
      .mockImplementationOnce(async () => {
        liveBoxes.add('sbx-second');
        return { sandboxId: 'sbx-second' };
      });
    sandbox.destroy.mockImplementation(async (sandboxId: string) => {
      liveBoxes.delete(sandboxId);
    });

    modelAlias.resolveSelectionForUser
      .mockResolvedValueOnce(ALIAS)
      .mockResolvedValueOnce(CODEX_ALIAS);
    const first = service.startSession('u1', {
      model: ALIAS.model,
      effort: ALIAS.effort,
    });
    await firstProvisionEntered;
    const second = other.startSession('u1', {
      model: CODEX_ALIAS.model,
      effort: CODEX_ALIAS.effort,
    });
    const results = Promise.allSettled([first, second]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseFirstProvision();
    const [firstResult, secondResult] = await results;

    expect(firstResult.status).toBe('fulfilled');
    expect(secondResult.status).toBe('rejected');
    expect(liveBoxes.size).toBe(1);
    expect(store.filter((item) => item.status === 'active')).toHaveLength(1);
  });

  it('destroys a provisioned sandbox when binding it to the session fails', async () => {
    const originalCreate = sessionModel.create.getMockImplementation();
    sessionModel.create.mockImplementationOnce(async (doc: any) => {
      const saved = await originalCreate!(doc);
      saved.save.mockRejectedValueOnce(new Error('mongo unavailable'));
      return saved;
    });

    await expect(start()).rejects.toThrow('mongo unavailable');
    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
  });

  it('retires a stale provisioning claim before starting after a process crash', async () => {
    const stale = await createSession({
      userId: 'u1',
      harness: 'claude-code',
      status: 'provisioning',
      createdAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    sessionModel.create.mockImplementation(async (doc: any) => {
      if (
        ['provisioning', 'active'].includes(doc.status) &&
        store.some(
          (item) =>
            String(item.userId) === String(doc.userId) &&
            ['provisioning', 'active'].includes(item.status),
        )
      ) {
        const duplicate: any = new Error('duplicate live session');
        duplicate.code = 11000;
        throw duplicate;
      }
      return createSession(doc);
    });

    const next = await start();

    expect(stale.status).toBe('ended');
    expect(next.status).toBe('active');
  });

  it("does not replace another user's live sandbox", async () => {
    const mine = await start();
    const theirs = await startWith(service, 'u2', 'claude-code');

    expect(sandbox.destroy).not.toHaveBeenCalled();
    expect(mine.status).toBe('active');
    expect(theirs.status).toBe('active');
  });

  it('provisions the sandbox with the context files the chosen harness reads', async () => {
    await start('codex');
    const codexFiles = sandbox.provision.mock.calls[0][0].files.map(
      (f: any) => f.path,
    );
    expect(codexFiles).toContain('AGENTS.md');
    expect(codexFiles).not.toContain('CLAUDE.md');

    sandbox.provision.mockClear();
    await start('claude-code');
    const claudeFiles = sandbox.provision.mock.calls[0][0].files.map(
      (f: any) => f.path,
    );
    expect(claudeFiles).toEqual(
      expect.arrayContaining(['AGENTS.md', 'CLAUDE.md']),
    );
  });

  it('tags the sandbox environment with the active harness for LiteLLM reporting', async () => {
    await start('opencode');
    const { env, files } = sandbox.provision.mock.calls[0][0];
    expect(JSON.stringify({ env, files })).toContain('harness=opencode');
    expect(LITELLM_TAG_HEADER).toBe('x-litellm-tags');
  });

  it('gives in-sandbox ATS tooling the same LiteLLM route and credential as generation', async () => {
    const oldUrl = process.env.RESUME_HARNESS_LITELLM_INTERNAL_URL;
    process.env.RESUME_HARNESS_LITELLM_INTERNAL_URL = 'http://litellm:4000';
    try {
      await start('codex');
      const { env } = sandbox.provision.mock.calls[0][0];
      expect(env.JOBOCATE_LITELLM_BASE_URL).toBe('http://litellm:4000');
      expect(env.JOBOCATE_LITELLM_API_KEY).toBe(candidateAccess.apiKey);
    } finally {
      if (oldUrl === undefined)
        delete process.env.RESUME_HARNESS_LITELLM_INTERNAL_URL;
      else process.env.RESUME_HARNESS_LITELLM_INTERNAL_URL = oldUrl;
    }
  });

  it('records the tier-resolved model and effort on the session', async () => {
    const session = await start();
    expect(modelAlias.resolveSelectionForUser).toHaveBeenCalledWith(
      'u1',
      ALIAS.model,
      ALIAS.effort,
    );
    expect(session.model).toBe(ALIAS.model);
    expect(session.effort).toBe(ALIAS.effort);
    expect(store[0].alias).toBe(ALIAS.alias);
  });

  it('refuses turns and look changes on a live session whose model is no longer offered', async () => {
    const session = await start();
    Object.assign(store[0], { alias: 'anthropic/claude-haiku-5-5/medium', model: 'claude-haiku-5-5' });
    sandbox.exec.mockClear();

    for (const attempt of [
      () => service.runTurn('u1', session.id, { instruction: 'make it punchier' }),
      () => service.selectTemplate('u1', session.id, { templateKey: 'modern-sans' }),
    ]) {
      await expect(attempt()).rejects.toThrow(/End the session, then choose Continue from here/);
    }
    expect(sandbox.exec).not.toHaveBeenCalled();
  });

  it('rejects an attempt to change harness on a live session', async () => {
    const session = await start('claude-code');

    await expect(
      service.runTurn('u1', session.id, {
        instruction: 'make it punchier',
        harness: 'codex',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // The session is untouched - no sandbox rebind, no extra provision.
    expect(sandbox.provision).toHaveBeenCalledTimes(1);
  });

  it('tells a first generation turn to use the saved session context before asking for it again', async () => {
    const session = await start('claude-code', {
      targetRole: 'Cloud Engineer',
      jobUrl: 'https://jobs.example.com/cloud-engineer',
    });
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('first draft'));

    await service.runTurn('u1', session.id, {
      instruction: 'Generate the resume using the added job description URL.',
    });

    const command = JSON.stringify(sandbox.exec.mock.calls[0][1]);
    expect(command).toMatch(/read AGENTS\.md, CANDIDATE\.md, and TEMPLATE\.tex/i);
    expect(command).toContain('already contains the saved target role and job description');
    expect(command).toContain('Do not ask the candidate to resend');
    expect(command).toContain('resume.tex is expected to be absent');
  });

  it('updates the same artifact in place rather than regenerating from zero', async () => {
    const session = await start();

    sandbox.readFile.mockResolvedValueOnce(resumeDoc('v1'));
    const first = await service.runTurn('u1', session.id, {
      instruction: 'build me a resume',
    });
    expect(first.latex).toBe(resumeDoc('v1'));

    sandbox.readFile.mockResolvedValueOnce(resumeDoc('v2'));
    const second = await service.runTurn('u1', session.id, {
      instruction: 'shorten the summary',
    });

    expect(second.latex).toBe(resumeDoc('v2'));
    expect(second.revision).toBe(2);
    // Same sandbox, same file - never a fresh provision on update.
    expect(sandbox.provision).toHaveBeenCalledTimes(1);
    const execTargets = sandbox.exec.mock.calls.map((c: any[]) => c[0]);
    expect(new Set(execTargets)).toEqual(new Set(['sbx-1']));
  });

  it('returns a saved generated document when only credit reconciliation is pending', async () => {
    const session = await start();
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('saved'));
    aiBudget.withCandidateLease.mockImplementationOnce(async (_u, _s, _a, run) => {
      await run(candidateAccess, ['logicalRunId=settlement-test']);
      throw Object.assign(new Error('Usage pending'), { code: 'AI_USAGE_RECONCILING' });
    });
    await expect(service.runTurn('u1', session.id, { instruction: 'Build my resume' })).resolves.toMatchObject({ revision: 1, latex: resumeDoc('saved') });
  });

  it('waits for the review that just finished to release the account instead of dropping the correction', async () => {
    const session = await start();
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('corrected'));
    aiBudget.withCandidateLease.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Another operation is already running for this account. Nothing was started.'), { code: 'AI_BUDGET_OPERATION_IN_PROGRESS' });
    });
    await expect(service.runTurn('u1', session.id, { instruction: 'Apply the review' })).resolves.toMatchObject({ revision: 1, latex: resumeDoc('corrected') });
  });

  it('records a conversational answer without creating a document revision', async () => {
    const session = await start('opencode');
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('v1'));
    await service.runTurn('u1', session.id, {
      instruction: 'Build my résumé.',
    });

    sandbox.exec.mockResolvedValueOnce({
      exitCode: 0,
      stdout: [
        JSON.stringify({
          type: 'text',
          part: { type: 'text', text: 'I will inspect the résumé.' },
        }),
        JSON.stringify({
          type: 'tool_use',
          part: {
            type: 'tool',
            tool: 'read',
            state: { status: 'completed', title: 'Read resume.tex' },
          },
        }),
        JSON.stringify({
          type: 'text',
          part: {
            type: 'text',
            text: 'I can tailor the summary, reorder supported sections, and tighten the layout. Tell me which role you want to emphasize.',
          },
        }),
      ].join('\n'),
      stderr: '',
    });
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('v1'));

    const answer = await service.runTurn('u1', session.id, {
      instruction: 'What else can you do?',
    });

    expect(answer.revision).toBe(1);
    expect(answer.documentChanged).toBe(false);
    expect(answer.summary).toContain('I can tailor the summary');
    expect(answer.summary).toContain('Tell me which role');
    expect(answer.summary).not.toContain('I will inspect');
    expect(answer.turns).toHaveLength(1);
    expect(answer.conversation.slice(-2)).toMatchObject([
      { role: 'user', text: 'What else can you do?' },
      {
        role: 'assistant',
        text: expect.stringContaining('I can tailor the summary'),
        revision: undefined,
      },
    ]);
    expect(latex.compile).toHaveBeenCalledTimes(1);
  });

  it('reaps an idle candidate sandbox but keeps a recently used session', async () => {
    const old = await startWith(service, 'u1', 'opencode');
    const recent = await startWith(service, 'u2', 'opencode');
    store.find((session) => session._id === old.id).updatedAt = new Date('2026-09-17T12:00:00Z');
    store.find((session) => session._id === recent.id).updatedAt = new Date('2026-09-17T12:19:00Z');

    const reaped = await service.reapIdleSessions(new Date('2026-09-17T12:20:00Z'));

    expect(reaped).toBe(1);
    expect(sandbox.destroy).toHaveBeenCalledWith(old.sandboxId);
    expect(sandbox.destroy).not.toHaveBeenCalledWith(recent.sandboxId);
    expect((await service.getSession('u1', old.id)).status).toBe('ended');
    expect((await service.getSession('u2', recent.id)).status).toBe('active');
  });

  it('does not invoke a turn if idle cleanup claimed its sandbox first', async () => {
    const session = await startWith(service, 'u1', 'opencode');
    sessionModel.updateOne.mockReturnValueOnce({
      exec: async () => ({ matchedCount: 0, modifiedCount: 0 }),
    });

    await expect(service.runTurn('u1', session.id, { instruction: 'Build a résumé.' }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(sandbox.exec).not.toHaveBeenCalled();
  });

  it('keeps the candidate container while a turn is running', async () => {
    const session = await startWith(service, 'u1', 'opencode');
    store[0].updatedAt = new Date(Date.now() - 20 * 60 * 1000);
    let finishTurn!: (result: any) => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    sandbox.exec.mockImplementationOnce(() => new Promise((resolve) => {
      finishTurn = resolve;
      started();
    }));

    const turn = service.runTurn('u1', session.id, { instruction: 'Build a résumé.' });
    await running;
    expect(await service.reapIdleSessions()).toBe(0);
    expect(sandbox.destroy).not.toHaveBeenCalled();
    finishTurn({ exitCode: 0, stdout: 'Done', stderr: '' });
    await turn;
  });

  it('asks every harness to answer a first-turn question without creating a résumé', async () => {
    for (const harness of ['opencode', 'claude-code', 'codex']) {
      const session = await start(harness);
      sandbox.exec.mockResolvedValueOnce({
        exitCode: 0,
        stdout: harness === 'opencode'
          ? JSON.stringify({ type: 'text', part: { type: 'text', text: 'I can help with your résumé.' } })
          : 'I can help with your résumé.',
        stderr: '',
      });
      sandbox.readFile.mockResolvedValueOnce(null);

      const answer = await service.runTurn('u1', session.id, {
        instruction: 'What can you do?',
      });

      const command = sandbox.exec.mock.calls.at(-1)?.[1]?.join(' ') || '';
      expect(command).toMatch(/answer.*question.*without.*edit/i);
      expect(command).not.toMatch(/Create resume\.tex from scratch/i);
      expect(answer.revision).toBe(0);
      expect(answer.documentChanged).toBe(false);
    }
    expect(latex.compile).not.toHaveBeenCalled();
  });

  it('streams normalized actions and assistant text across split and unterminated JSONL records', async () => {
    const session = await start('opencode');
    const records = [
      JSON.stringify({ type: 'tool_use', part: { type: 'tool', callID: 'read-1', tool: 'read', state: { status: 'running' } } }),
      JSON.stringify({ type: 'tool_use', part: { type: 'tool', callID: 'read-1', tool: 'read', state: { status: 'completed' } } }),
      JSON.stringify({ type: 'text', part: { type: 'text', text: 'I can help with your résumé.' } }),
    ];
    const output = records.join('\n');
    sandbox.execStream.mockImplementationOnce(async (_id: string, _command: string[], onChunk: (chunk: string) => void) => {
      onChunk(output.slice(0, 31));
      onChunk(output.slice(31));
      return { exitCode: 0, stdout: output, stderr: '' };
    });
    sandbox.readFile.mockResolvedValueOnce(null);
    const events: any[] = [];

    const answer = await service.runTurnStreaming('u1', session.id, {
      instruction: 'What can you do?',
    }, (event) => events.push(event));

    expect(events).toEqual(expect.arrayContaining([
      { type: 'activity', activity: { id: 'read-1', kind: 'tool', label: 'Read', status: 'running' } },
      { type: 'activity', activity: { id: 'read-1', kind: 'tool', label: 'Read', status: 'completed' } },
      { type: 'token', text: 'I can help with your résumé.' },
    ]));
    expect(answer.summary).toBe('I can help with your résumé.');
    expect(answer.conversation.at(-1)).toMatchObject({
      role: 'assistant',
      activities: [{ id: 'read-1', kind: 'tool', label: 'Read', status: 'completed' }],
    });
  });

  it('does not create a revision or repeat a false success when repair restores the previous source', async () => {
    const session = await start('opencode');
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('v1'));
    await service.runTurn('u1', session.id, {
      instruction: 'Build my résumé.',
    });

    sandbox.exec.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({
        type: 'text',
        part: {
          type: 'text',
          text: 'Done. I tailored the résumé and built the PDF.',
        },
      }),
      stderr: '',
    });
    sandbox.readFile
      .mockResolvedValueOnce(STUB)
      .mockResolvedValueOnce(resumeDoc('v1'));

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Tailor it more closely to the job.',
    });

    expect(result.revision).toBe(1);
    expect(result.documentChanged).toBe(false);
    expect(result.turns).toHaveLength(1);
    expect(result.summary).toMatch(/saved résumé is unchanged/i);
    expect(result.summary).not.toMatch(/resume\.tex/);
    expect(result.summary).not.toMatch(/done|tailored the résumé/i);
  });

  it('treats the existing document as untrusted output on every update', async () => {
    const session = await start('opencode');

    await service.runTurn('u1', session.id, {
      instruction: 'create the first version',
    });

    await service.runTurn('u1', session.id, {
      instruction: 'make the presentation cleaner',
    });

    const command = JSON.stringify(sandbox.exec.mock.calls[1]);
    expect(command).toContain('CANDIDATE.md');
    expect(command).toMatch(/unsupported|untrusted/i);
  });

  it('writes later chat facts over earlier ones before the next turn and the repair', async () => {
    const session = await start('opencode');
    const jane = [
      '\\documentclass{article}',
      '\\begin{document}',
      'Jane Doe',
      'Engineer at Acme in Ottawa, 2020 to 2024.',
      'Built checkout payments for the storefront team.',
      '\\end{document}',
    ].join('\n');
    const janeRevised = jane.replace('storefront', 'retail');
    sandbox.readFile.mockResolvedValueOnce(jane);

    await service.runTurn('u1', session.id, {
      instruction: 'Write a resume for Jane Doe, an engineer at Acme in Ottawa.',
    });

    sandbox.writeFiles.mockClear();
    sandbox.exec.mockClear();
    sandbox.readFile
      .mockResolvedValueOnce(janeRevised)
      .mockResolvedValueOnce(janeRevised)
      .mockResolvedValueOnce(janeRevised);
    await service.runTurn('u1', session.id, {
      instruction: 'Change the name to Alicia Chen and the employer to Globex.',
    });

    const facts = sandbox.writeFiles.mock.calls
      .flatMap((call: any[]) => call[1])
      .filter((file: { path: string }) => file.path === 'SESSION_FACTS.md');
    expect(facts.at(-1).contents).toContain('Jane Doe');
    expect(facts.at(-1).contents).toContain('Alicia Chen');
    expect(facts.at(-1).contents).toContain('Turn 1 (history)');
    expect(facts.at(-1).contents).toContain('Turn 2 (latest — source)');

    const update = JSON.stringify(sandbox.exec.mock.calls[0]);
    const repair = JSON.stringify(sandbox.exec.mock.calls[1]);
    for (const command of [update, repair]) {
      expect(command).toContain('SESSION_FACTS.md');
      expect(command).toContain('Alicia Chen');
      expect(command).toMatch(/later turn replaces a conflicting earlier turn and the profile/i);
    }
  });

  it('tells the candidate a turn timed out without naming the harness or Docker', async () => {
    await start('claude-code');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'Docker command timed out after 120 seconds.',
    });

    await expect(service.runTurn('u1', 'sess-1', { instruction: 'Build it' }))
      .rejects.toThrow('The résumé could not be finished in time. Try again.');
  });

  it('records a failed turn on the session and still rethrows the original error', async () => {
    const session = await start('claude-code');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'Docker command timed out after 120 seconds.',
    });
    sessionModel.updateOne.mockClear();

    await expect(service.runTurn('u1', session.id, { instruction: 'Build it' }))
      .rejects.toThrow('The résumé could not be finished in time. Try again.');

    expect(sessionModel.updateOne).toHaveBeenCalledWith(
      { _id: session.id, userId: 'u1' },
      {
        $push: {
          failures: {
            $each: [{
              at: expect.any(Date),
              kind: 'turn',
              message: expect.stringContaining('exited 1 (timed out)'),
            }],
            $slice: -20,
          },
        },
      },
    );
  });

  it('records the exit code but never the résumé text the harness printed', async () => {
    const session = await start('claude-code');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: 'Jane Candidate jane@example.com built payments',
      stderr: '',
    });
    sessionModel.updateOne.mockClear();

    await expect(service.runTurn('u1', session.id, { instruction: 'Build it' }))
      .rejects.toThrow('Jane Candidate jane@example.com built payments');

    const push = sessionModel.updateOne.mock.calls
      .map(([, update]: any[]) => update?.$push?.failures?.$each?.[0])
      .find(Boolean);
    expect(push.message).toContain('exited 1');
    expect(push.message).not.toContain('jane@example.com');
    expect(push.message).not.toContain('Jane Candidate');
  });

  it('records a failed turn when the sandbox rejects the pre-turn file write', async () => {
    const session = await start('claude-code');
    sandbox.writeFiles.mockRejectedValueOnce(new Error('gateway timeout'));
    sessionModel.updateOne.mockClear();

    await expect(service.runTurn('u1', session.id, { instruction: 'Build it' }))
      .rejects.toThrow('gateway timeout');

    expect(sessionModel.updateOne).toHaveBeenCalledWith(
      { _id: session.id, userId: 'u1' },
      { $push: { failures: { $each: [expect.objectContaining({ kind: 'turn' })], $slice: -20 } } },
    );
  });

  it('fails the turn when the harness command exits non-zero instead of compiling stale output', async () => {
    const session = await start('opencode');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'model route failed',
    });

    await expect(
      service.runTurn('u1', session.id, { instruction: 'build it' }),
    ).rejects.toThrow(/model route failed/);
    expect(sandbox.exec).toHaveBeenCalledWith(
      expect.any(String), expect.any(Array), expect.objectContaining({ timeoutSeconds: 120 }),
    );
    expect(latex.compile).not.toHaveBeenCalled();
    expect(session.revision).toBe(0);
  });

  it('surfaces the structured Codex failure ahead of its generic stdin diagnostic', async () => {
    await start('codex');
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: JSON.stringify({ type: 'turn.failed', error: { message: 'Model unavailable for this account' } }),
      stderr: 'Reading additional input from stdin...',
    });
    await expect(service.runTurn('u1', 'sess-1', { instruction: 'Build it' }))
      .rejects.toThrow(/Model unavailable for this account/);
  });

  it('feeds a compile failure back to the harness instead of failing the request', async () => {
    const session = await start();
    latex.compile
      .mockResolvedValueOnce({
        ok: false,
        log: '! Undefined control sequence.',
        pdfBase64: '',
      } as any)
      .mockResolvedValueOnce({ ok: true, log: '', pdfBase64: 'JVBER' } as any);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'build me a resume',
    });

    expect(result.compiled).toBe(true);
    // Two harness invocations: the original turn, then the self-correction.
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(sandbox.exec.mock.calls[1])).toContain(
      'Undefined control sequence',
    );
  });

  /**
   * The reported failure, end to end.
   *
   * A session reported "revision 1 · build passing" and then
   * "revision 2 · build passing", and the PDF contained the single line
   * `< newlycreatedresumecontent >`. The build genuinely did pass — filler
   * typesets as cleanly as a career — so the compiler could never have caught
   * it, and nothing else was looking.
   */
  const STUB = [
    '\\documentclass{article}',
    '\\begin{document}',
    '< newlycreatedresumecontent >',
    '\\end{document}',
  ].join('\n');

  const PLACEHOLDER_DRAFT = [
    '\\documentclass{article}',
    '\\begin{document}',
    'Jordan Reyes',
    '\\section*{Summary}',
    '[Your professional summary]',
    '\\section*{Experience}',
    '[Your role, company, dates, and achievements]',
    '\\section*{Skills}',
    '[Your skills]',
    '\\section*{Education}',
    '[Your degree and school]',
    '\\end{document}',
  ].join('\n');

  it('preserves and renders a placeholder draft when the candidate has no career facts', async () => {
    candidateContext.build.mockResolvedValueOnce({
      markdown: '# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n',
      missing: [],
      optionalGaps: ['experience', 'education', 'skills'],
      hasEnoughToGenerate: true,
      summary: { name: 'Jordan Reyes', roles: [] },
    });
    const session = await start('opencode');
    sandbox.readFile.mockResolvedValueOnce(PLACEHOLDER_DRAFT);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Generate my résumé based on the job description.',
    });

    expect(result.revision).toBe(1);
    expect(result.documentChanged).toBe(true);
    expect(result.latex).toContain('[Your professional summary]');
    expect(result.pdfBase64).toBe('JVBER');
    expect(result.hasCurrentPdf).toBe(true);
    expect(result.contentWarnings.length).toBeGreaterThan(0);
    expect(await service.getPdf('u1', session.id)).toBe('JVBERg==');
  });

  it('treats a document that compiles but is still a placeholder as unfinished', async () => {
    const session = await start();
    sandbox.readFile.mockResolvedValueOnce(STUB);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'build it',
    });

    // Two harness invocations: the original turn, then the content repair.
    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    // And the repair names what was wrong rather than saying "try again".
    expect(JSON.stringify(sandbox.exec.mock.calls[1])).toContain(
      'newlycreatedresumecontent',
    );
    // The retry produced a real document, so nothing is left to warn about.
    expect(result.contentWarnings).toEqual([]);
  });

  it('does not publish a career summary from a sparse candidate profile', async () => {
    candidateContext.build.mockResolvedValueOnce({
      markdown: '# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n',
      missing: [],
      optionalGaps: ['experience', 'education', 'skills'],
      hasEnoughToGenerate: true,
      summary: { name: 'Jordan Reyes', roles: [] },
    });
    const session = await start('opencode');
    const hallucinated = [
      '\\documentclass{article}',
      '\\begin{document}',
      'Jordan Reyes',
      '\\section*{Summary}',
      'Software engineering professional focused on technical solutions.',
      '\\end{document}',
    ].join('\n');
    const contactOnly = [
      '\\documentclass{article}',
      '\\begin{document}',
      'Jordan Reyes\\\\',
      'jordan@example.com',
      '\\end{document}',
    ].join('\n');
    sandbox.readFile
      .mockResolvedValueOnce(hallucinated)
      .mockResolvedValueOnce(contactOnly);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'build it',
    });

    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(sandbox.exec.mock.calls[1])).toMatch(
      /no career evidence/i,
    );
    expect(result.contentWarnings.join(' ')).toMatch(/no career facts/i);
    expect(result.pdfBase64).toBeUndefined();
  });

  it('records the problem rather than claiming success when it cannot be fixed', async () => {
    const session = await start();
    // Every read returns the stub: the harness never recovers.
    sandbox.readFile
      .mockResolvedValueOnce(STUB)
      .mockResolvedValueOnce(STUB)
      .mockResolvedValueOnce(STUB);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'build it',
    });

    // The build really did pass, and saying otherwise would be a different lie.
    expect(result.compiled).toBe(true);
    // But the screen is told the document is not a résumé.
    expect(result.contentWarnings.length).toBeGreaterThan(0);
    expect(result.contentWarnings.join(' ')).toMatch(
      /newlycreatedresumecontent/,
    );
  });

  it('does not publish a contact-only PDF as a completed resume', async () => {
    candidateContext.build.mockResolvedValueOnce({
      markdown: '# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n',
      missing: [],
      optionalGaps: ['experience', 'education', 'skills'],
      hasEnoughToGenerate: true,
      summary: { name: 'Jordan Reyes', roles: [] },
    });
    const session = await start();
    const contactOnly = [
      '\\documentclass{article}',
      '\\begin{document}',
      'Jordan Reyes\\\\',
      'jordan@example.com',
      '\\end{document}',
    ].join('\n');
    sandbox.readFile.mockResolvedValue(contactOnly);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'build it',
    });

    expect(result.contentWarnings.join(' ')).toMatch(/no career facts/i);
    expect(result.pdfBase64).toBeUndefined();
    expect(result.hasCurrentPdf).toBe(false);
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('withholds an already stored contact-only PDF when the session is read', async () => {
    candidateContext.build.mockResolvedValueOnce({
      markdown: '# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n',
      missing: [],
      optionalGaps: ['experience', 'education', 'skills'],
      hasEnoughToGenerate: true,
      summary: { name: 'Jordan Reyes', roles: [] },
    });
    const started = await start();
    const stored = store.find((item) => String(item._id) === started.id);
    stored.latex = [
      '\\documentclass{article}',
      '\\begin{document}',
      'Jordan Reyes\\\\',
      'jordan@example.com',
      '\\end{document}',
    ].join('\n');
    stored.compiled = true;
    stored.pdfKey = 'resume-harness/u1/sess-1/revisions/1.pdf';
    stored.revision = 1;
    stored.contentWarnings = [];

    const current = await service.getSession('u1', started.id);

    expect(current.contentWarnings.join(' ')).toMatch(/no career facts/i);
    expect(current.hasCurrentPdf).toBe(false);
    await expect(service.getPdf('u1', started.id)).resolves.toBeNull();
    expect(storage.getBuffer).not.toHaveBeenCalled();
  });

  it('carries the artifact forward when starting a new session on another harness', async () => {
    const original = await start('claude-code');
    sandbox.readFile.mockResolvedValueOnce(resumeDoc('carried'));
    await service.runTurn('u1', original.id, { instruction: 'build it' });

    const next = await start('codex', {
      carryFromSessionId: original.id,
    });

    expect(store.find((item) => String(item._id) === next.id).harness).toBe(
      'codex',
    );
    expect(next.latex).toBe(resumeDoc('carried'));
    const seeded = sandbox.provision.mock.calls[1][0].files.find(
      (f: any) => f.path === 'resume.tex',
    );
    expect(seeded.contents).toBe(resumeDoc('carried'));
  });

  it('tears the sandbox down when the session ends and refuses further turns', async () => {
    const session = await start();
    await service.endSession('u1', session.id);

    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
    await expect(
      service.runTurn('u1', session.id, { instruction: 'again' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('archives and restores the generated resume together with its session', async () => {
    const session = await start();
    const stored = store.find((item) => String(item._id) === session.id);
    stored.turns = [{ revision: 1, instruction: 'Legacy revision' }];
    stored.save.mockClear();
    stored.save.mockRejectedValue(
      new Error('turns.0.kind: Path `kind` is required.'),
    );

    const archived = await service.archiveSession('u1', session.id);

    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
    expect(archived.status).toBe('ended');
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.sandboxId).toBeUndefined();
    expect(stored.save).not.toHaveBeenCalled();

    const restored = await service.restoreSession('u1', session.id);

    expect(restored.archivedAt).toBeUndefined();
    expect(restored.status).toBe('ended');
    expect(restored.revisionCount).toBe(1);
    expect(stored.save).not.toHaveBeenCalled();
  });

  it('permanently deletes an older active session without validating legacy turns', async () => {
    const session = await start();
    const stored = store.find((item) => String(item._id) === session.id);
    stored.turns = [{ revision: 1, instruction: 'Legacy revision' }];
    stored.save.mockClear();
    stored.save.mockRejectedValue(
      new Error('turns.0.kind: Path `kind` is required.'),
    );

    await expect(service.deleteSession('u1', session.id)).resolves.toEqual({
      deleted: true,
    });

    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
    expect(stored.save).not.toHaveBeenCalled();
    expect(sessionModel.updateOne).toHaveBeenCalledWith(
      { _id: session.id, userId: 'u1' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'ended' }),
        $unset: { sandboxId: 1 },
      }),
    );
    expect(store).toHaveLength(0);
  });

  it('does not leak the session of another user', async () => {
    const session = await start();
    await expect(
      service.runTurn('someone-else', session.id, { instruction: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // --------------------------------------------- Word résumé keeping its layout ---

  it('opens an original Word résumé as revision 1 and never resolves a template', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    const id = session.id;

    expect(templates.resolve).not.toHaveBeenCalled();
    expect(latex.openOriginal).toHaveBeenCalledWith('sbx-1', WORD_UPLOAD);
    expect(latex.compile).toHaveBeenCalledWith('sbx-1', Buffer.from('DOCX-BASE'));
    expect(store.find((item) => String(item._id) === id).baseDocxKey).toBe(
      `resume-harness/u1/${id}/base.docx`,
    );
    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${id}/revisions/1.pdf`,
      Buffer.from('JVBER', 'base64'),
      { contentType: 'application/pdf' },
    );
    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${id}/revisions/1.docx`,
      Buffer.from('UEsDBA==', 'base64'),
      { contentType: DOCX_TYPE },
    );
    expect(session.keepsOriginalLayout).toBe(true);
    expect(session.revision).toBe(1);
    expect(session.latex).toBe(wordSource('original'));
    expect(session.hasCurrentPdf).toBe(true);
    expect(session.templateKey).toBeUndefined();
    expect(session.turns).toEqual([
      expect.objectContaining({
        kind: 'restore',
        instruction: 'Opened your original résumé.',
        revision: 1,
        compiled: true,
        hasPdf: true,
      }),
    ]);
  });

  it('refuses to open a Word original that does not build, and destroys its sandbox', async () => {
    latex.compile.mockResolvedValueOnce({ ok: false, log: 'bad', pdfBase64: '' });

    await expect(start('claude-code', { original: WORD_UPLOAD })).rejects.toThrow(
      'We could not open your original résumé. Upload the Word version, or pick a template.',
    );
    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(store[0].status).toBe('failed');
  });

  it('removes every file already stored when saving the opened original fails', async () => {
    storage.put
      .mockImplementationOnce(async () => ({}))
      .mockImplementationOnce(async () => ({}))
      .mockImplementationOnce(async () => {
        throw new Error('disk full');
      });

    await expect(start('claude-code', { original: WORD_UPLOAD })).rejects.toThrow('disk full');
    expect(storage.delete).toHaveBeenCalledWith('resume-harness/u1/sess-1/base.docx');
    expect(storage.delete).toHaveBeenCalledWith('resume-harness/u1/sess-1/revisions/1.pdf');
    expect(sandbox.destroy).toHaveBeenCalledWith('sbx-1');
  });

  it('writes a Word turn through the build with the base, and stores the PDF and DOCX', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    const id = session.id;
    sandbox.readFile.mockResolvedValueOnce(wordSource('edited'));
    latex.compile.mockResolvedValueOnce({
      ok: true, log: '', pdfBase64: 'JVBER', docxBase64: 'UEsDBA==',
    });

    const result = await service.runTurn('u1', id, {
      instruction: 'Shorten the Stripe bullet',
    });

    expect(sandbox.readFile).toHaveBeenCalledWith('sbx-1', 'resume.txt');
    expect(latex.compile).toHaveBeenLastCalledWith('sbx-1', Buffer.from('DOCX-BASE'));
    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${id}/revisions/2.docx`,
      Buffer.from('UEsDBA==', 'base64'),
      { contentType: DOCX_TYPE },
    );
    expect(result.revision).toBe(2);
    expect(result.documentChanged).toBe(true);
    expect(result.hasCurrentPdf).toBe(true);
    expect(JSON.stringify(sandbox.exec.mock.calls[0])).toContain(
      'python /opt/jobocate/jobocate_docx.py build',
    );
    expect(JSON.stringify(sandbox.exec.mock.calls[0])).not.toContain('latexmk');
  });

  it('copies the Word base, PDF and DOCX under the new session when it is carried forward', async () => {
    const original = await start('claude-code', { original: WORD_UPLOAD });
    const next = await start('codex', { carryFromSessionId: original.id });

    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${next.id}/base.docx`,
      Buffer.from('DOCX-BASE'),
      expect.anything(),
    );
    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${next.id}/revisions/1.docx`,
      Buffer.from('DOCX-BUILT'),
      expect.anything(),
    );
    const files = sandbox.provision.mock.calls[1][0].files;
    expect(files.find((f: any) => f.path === 'resume.txt').contents).toBe(wordSource('original'));
    expect(files.find((f: any) => f.path === 'base.docx').bytes).toEqual(Buffer.from('DOCX-BASE'));
    expect(files.some((f: any) => f.path === 'resume.tex')).toBe(false);
    expect(next.keepsOriginalLayout).toBe(true);
    expect(templates.resolve).not.toHaveBeenCalled();
  });

  it('refuses a template or look change on a Word résumé before touching the sandbox', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.writeFiles.mockClear();

    await expect(
      service.selectTemplate('u1', session.id, { templateKey: 'classic-serif' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.applyVibe('u1', session.id, { vibe: { accent: 'blue' } }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(sandbox.writeFiles).not.toHaveBeenCalled();
  });

  it('deletes every Word file of a session, including each revision', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.readFile.mockResolvedValueOnce(wordSource('edited'));
    await service.runTurn('u1', session.id, { instruction: 'Tighten bullet two' });

    await service.deleteSession('u1', session.id);

    const id = session.id;
    expect(storage.delete.mock.calls.map(([key]: [string]) => key)).toEqual(
      expect.arrayContaining([
        `resume-harness/u1/${id}/base.docx`,
        `resume-harness/u1/${id}/revisions/1.pdf`,
        `resume-harness/u1/${id}/revisions/1.docx`,
        `resume-harness/u1/${id}/revisions/2.pdf`,
        `resume-harness/u1/${id}/revisions/2.docx`,
      ]),
    );
  });

  it('never exposes a storage key in the session the candidate sees', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });

    const view = await service.getSession('u1', session.id);

    expect(view.keepsOriginalLayout).toBe(true);
    expect(JSON.stringify(view)).not.toContain('resume-harness/');
    expect(view).not.toHaveProperty('baseDocxKey');
    for (const turn of view.turns) {
      expect(turn).not.toHaveProperty('pdfKey');
      expect(turn).not.toHaveProperty('docxKey');
    }
  });

  it('repairs a turn that dropped paragraphs once, and still publishes the PDF', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.readFile
      .mockResolvedValueOnce('p1 (heading): [[1]]Jordan Reyes')
      .mockResolvedValueOnce(wordSource('edited'));

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Tighten the summary',
    });

    expect(sandbox.exec).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(sandbox.exec.mock.calls[1])).toContain(
      'disappeared although nobody asked to remove them',
    );
    expect(result.contentWarnings).toEqual([]);
    expect(result.hasCurrentPdf).toBe(true);
    expect(storage.put).toHaveBeenCalledWith(
      `resume-harness/u1/${session.id}/revisions/2.pdf`,
      expect.any(Buffer),
      expect.anything(),
    );
  });

  it('withholds the PDF of a Word turn that still carries invented filler', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    const filler = wordSource('edited').replace(
      'Mentored three engineers',
      'Mentored < newlycreatedresumecontent >',
    );
    sandbox.readFile
      .mockResolvedValueOnce(filler)
      .mockResolvedValueOnce(filler)
      .mockResolvedValueOnce(filler);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Mention mentoring',
    });

    expect(result.contentWarnings.join(' ')).toMatch(/placeholder token/);
    expect(storage.put.mock.calls.map(([key]: [string]) => key)).not.toContain(
      `resume-harness/u1/${session.id}/revisions/2.pdf`,
    );
    expect(storage.put.mock.calls.map(([key]: [string]) => key)).not.toContain(
      `resume-harness/u1/${session.id}/revisions/2.docx`,
    );
    await expect(service.getDocx('u1', session.id)).resolves.toBeNull();
  });

  it('restores an earlier Word revision by rewriting its text view and Word file', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.readFile.mockResolvedValueOnce(wordSource('edited'));
    await service.runTurn('u1', session.id, { instruction: 'Tighten bullet two' });
    sandbox.writeFiles.mockClear();

    const restored = await service.restoreRevision('u1', session.id, 1);

    expect(sandbox.writeFiles).toHaveBeenCalledWith(
      'sbx-1',
      expect.arrayContaining([{ path: 'resume.txt', contents: wordSource('original') }]),
    );
    expect(sandbox.writeFiles.mock.calls[0][1].map((f: any) => f.path)).not.toContain('TEMPLATE.tex');
    expect(restored.revision).toBe(3);
    expect(store.find((item) => String(item._id) === session.id).docxKey).toBe(
      `resume-harness/u1/${session.id}/revisions/1.docx`,
    );
  });

  it('serves the built Word file to its owner only, and never for a LaTeX session', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });

    await expect(service.getDocx('u1', session.id)).resolves.toBe(
      Buffer.from('DOCX-BUILT').toString('base64'),
    );
    await expect(service.getDocx('someone-else', session.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const latexSession = await start('claude-code');
    await expect(service.getDocx('u1', latexSession.id)).resolves.toBeNull();
  });

  it('puts the Word text back and reports the loss when repair keeps dropping paragraphs', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    const truncated = 'p1 (heading): [[1]]Jordan Reyes';
    sandbox.readFile
      .mockResolvedValueOnce(truncated)
      .mockResolvedValueOnce(truncated)
      .mockResolvedValueOnce(truncated);

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Tighten the summary',
    });

    expect(sandbox.writeFiles).toHaveBeenLastCalledWith('sbx-1', [
      { path: 'resume.txt', contents: wordSource('original') },
    ]);
    expect(result.documentChanged).toBe(false);
    expect(result.revision).toBe(1);
    expect(result.summary).toMatch(/some of your lines would have been lost/);
  });

  it('does not publish a Word turn whose only change is the bracketed kind note', async () => {
    const session = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.readFile.mockResolvedValueOnce(
      wordSource('original').replace('p2 (line)', 'p2 (bullet)'),
    );

    const result = await service.runTurn('u1', session.id, {
      instruction: 'Make the title a bullet',
    });

    expect(sandbox.writeFiles).toHaveBeenLastCalledWith('sbx-1', [
      { path: 'resume.txt', contents: wordSource('original') },
    ]);
    expect(result.documentChanged).toBe(false);
    expect(result.revision).toBe(1);
    expect(result.summary).toMatch(/could not apply that request/);
  });

  it('judges a carried Word résumé against its original text, not the latest draft', async () => {
    const filler = (marker: string) =>
      wordSource(marker).replace(
        'Mentored three engineers',
        'Mentored < newlycreatedresumecontent >',
      );
    const original = await start('claude-code', { original: WORD_UPLOAD });
    sandbox.readFile
      .mockResolvedValueOnce(filler('first'))
      .mockResolvedValueOnce(filler('first'))
      .mockResolvedValueOnce(filler('first'));
    await service.runTurn('u1', original.id, { instruction: 'Mention mentoring' });

    const next = await start('codex', { carryFromSessionId: original.id });
    sandbox.readFile
      .mockResolvedValueOnce(filler('again'))
      .mockResolvedValueOnce(filler('again'))
      .mockResolvedValueOnce(filler('again'));
    const result = await service.runTurn('u1', next.id, {
      instruction: 'Tighten bullet two',
    });

    expect(result.contentWarnings.join(' ')).toMatch(/placeholder token/);
  });

  it('checks for a cancel before retrying a busy budget, so no paid turn starts after cancel', async () => {
    (service as any).operations = {
      checkpoint: jest.fn(() => {
        throw new Error('cancelled');
      }),
      onCancelled: jest.fn(),
    };
    aiBudget.withCandidateLease.mockRejectedValueOnce(
      Object.assign(new Error('busy'), { code: 'AI_BUDGET_OPERATION_IN_PROGRESS' }),
    );
    const run = jest.fn(async () => ({}) as any);

    await expect(
      (service as any).withBudgetedResult('u1', 'resume_agent_turn', { sessionId: 'sess-1' }, run),
    ).rejects.toThrow('cancelled');
    expect(aiBudget.withCandidateLease).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not retry a budget error that is not a busy account', async () => {
    aiBudget.withCandidateLease.mockRejectedValueOnce(new Error('boom'));

    await expect(
      (service as any).withBudgetedResult('u1', 'resume_agent_turn', { sessionId: 'sess-1' }, jest.fn()),
    ).rejects.toThrow('boom');
    expect(aiBudget.withCandidateLease).toHaveBeenCalledTimes(1);
  });
});
