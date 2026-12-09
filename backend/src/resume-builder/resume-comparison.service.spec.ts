import { BadRequestException, NotFoundException } from '@nestjs/common';
import mongoose from 'mongoose';
import { ResumeSchema } from '../schemas/resume.schema';
import { ResumeComparisonService } from './resume-comparison.service';
import { AtsParseabilityService } from '../ats/ats-parseability.service';
import { AtsMatchService } from '../ats/ats-match.service';
import { layoutTemplate, readOriginalLayout, reproducibility } from './original-layout';

jest.mock('./original-layout', () => ({
  ORIGINAL_LAYOUT_KEY: 'original-layout',
  readOriginalLayout: jest.fn(),
  reproducibility: jest.fn(),
  layoutTemplate: jest.fn(),
}));

describe('ResumeComparisonService', () => {
  const userId = '507f1f77bcf86cd799439011';
  const resume = {
    _id: 'resume-1',
    userId: { toString: () => userId },
    creationMethod: 'imported',
    fullName: 'Jordan Reyes',
    email: 'jordan@example.com',
    summary: 'Results-driven engineer with a proven track record.',
    skills: ['TypeScript'],
    experience: [
      {
        title: 'Engineer',
        company: 'Acme',
        startDate: '2022-01',
        achievements: ['Built APIs.', 'Built services.'],
      },
    ],
  };

  const resumeModel = {
    findOne: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const aiContent = {
    analyze: jest.fn(() => ({
      composite: 78,
      detectorVersion: 'test',
      weightingVersion: 'test',
      signals: {
        sentenceLengthVariance: { value: 0, likelihood: 82, explanation: 'Sentence lengths are too uniform.' },
        vocabularyDiversity: { value: 0.5, likelihood: 30, explanation: 'Vocabulary is varied.' },
        repetitiveSentenceOpeners: { value: 0.5, likelihood: 75, explanation: 'Openers repeat.' },
        stockPhrases: { value: 1, likelihood: 90, explanation: 'Stock phrases were found.' },
        punctuationBulletSectionRegularity: { value: 1, likelihood: 70, explanation: 'Bullets are overly regular.' },
        readability: { value: 60, likelihood: 45, explanation: 'Readability is near the configured center.' },
      },
    })),
  };
  const jobDescriptions = {
    resolve: jest.fn(),
  };
  const storage = {
    put: jest.fn().mockResolvedValue({ key: 'resumes/compare/original.pdf' }),
    getBuffer: jest.fn().mockResolvedValue(Buffer.from('%PDF-preview')),
  };
  const parser = { extractText: jest.fn(), heuristicParse: jest.fn() };
  const agent = {
    review: jest.fn().mockResolvedValue({
      source: 'agent-session', sessionId: 'review-1', harness: 'opencode', modelAlias: 'automatic',
      ats: { explanation: 'Review of the original document.' }, match: { explanation: 'Review against the job.' }, annotations: [],
    }),
    beginReview: jest.fn().mockResolvedValue({ pending: true, sessionId: 'review-1' }),
  };
  const harness = { startSession: jest.fn() };
  const aliases = { resolveAutomaticForUser: jest.fn() };
  const reviews = { findOne: jest.fn() };

  let service: ResumeComparisonService;

  beforeEach(() => {
    jest.clearAllMocks();
    parser.extractText.mockResolvedValue('John Doe\nSummary\nDeveloper with Kubernetes experience.\nExperience\nSoftware Engineer | Example Co\nDeployed 8 containerised services.');
    parser.heuristicParse.mockReturnValue({ summary: 'Developer with Kubernetes experience.', experience: [{ title: 'Software Engineer', company: 'Example Co', achievements: ['Deployed 8 containerised services.'] }], skills: [], education: [] });
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(resume) });
    service = new (ResumeComparisonService as any)(
      resumeModel as any,
      aiContent as any,
      jobDescriptions as any,
      storage as any,
      parser as any,
      new AtsParseabilityService(),
      new AtsMatchService(),
      agent,
      harness,
      aliases,
      reviews,
    );

  });

  it('requires a job description or URL before comparison starts', async () => {
    await expect(service.compare('resume-1', userId, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('resolves a job URL and matches against the extracted posting', async () => {
    jobDescriptions.resolve.mockResolvedValue({ description: 'TypeScript and AWS role' });

    const result = await service.compare('resume-1', userId, {
      jobUrl: 'https://jobs.example.com/role',
    } as any);

    expect(result.match.coverage).toBe(50);
    expect(result.ats.missingSections).toEqual(['education', 'achievements']);

  });

  it('uses an explicitly changed job URL instead of stale saved description', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      source: { jobDescription: 'Old posting' },
    }) });
    jobDescriptions.resolve.mockResolvedValue({ description: 'New posting' });

    await service.compare('resume-1', userId, {
      jobDescription: '',
      jobUrl: 'https://jobs.example.com/new',
    });

    expect(jobDescriptions.resolve).toHaveBeenCalledWith('https://jobs.example.com/new');

  });

  it('retains an uploaded source file for an owned imported resume', async () => {
    const owned = {
      ...resume,
      source: { originalFilename: 'resume.pdf' } as any,
      save: jest.fn().mockResolvedValue(undefined),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(owned) });
    const file = {
      originalname: 'resume.pdf',
      mimetype: 'text/html',
      buffer: Buffer.from('%PDF-preview'),
    } as any;

    await (service as any).attachSource('resume-1', userId, file);
    const document = await (service as any).getSource('resume-1', userId);

    expect(document.buffer.toString()).toBe('%PDF-preview');
    expect(document.mimeType).toBe('application/pdf');
    expect(owned.source).toEqual(expect.objectContaining({ storageKey: expect.any(String) }));
  });

  it('does not fill an original résumé from the heading heuristic', async () => {
    const saved = { ...resume, fullName: '', summary: '', experience: [], skills: [], education: [], achievements: [],
      source: { storageKey: `resumes/compare/${userId}/original.pdf`, originalFilename: 'resume.pdf', jobDescription: 'Backend engineer' },
      save: jest.fn().mockResolvedValue(undefined) };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(saved) });
    parser.extractText.mockResolvedValue('Alex Chen\nEngineering Description\nDesigned distributed systems for billing.');

    const result = await service.compare('resume-1', userId, {});

    expect(parser.heuristicParse).not.toHaveBeenCalled();
    expect(saved.save).not.toHaveBeenCalled();
    expect(saved.summary).toBe('');
    expect(result.details).toEqual({});
    expect(result.ats.missingSections).toEqual([]);
    expect(result.ats.explanation).not.toContain('Missing sections');
    expect(agent.beginReview).toHaveBeenCalledWith(
      expect.objectContaining({ missingSections: [] }),
      expect.objectContaining({ forceRefresh: false }),
    );
  });

  it('retains a legacy DOC source with its safe server-side content type', async () => {
    const owned = {
      ...resume,
      source: { originalFilename: 'resume.doc' } as any,
      save: jest.fn().mockResolvedValue(undefined),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(owned) });

    await service.attachSource('resume-1', userId, {
      originalname: 'resume.doc',
      mimetype: 'application/octet-stream',
      buffer: Buffer.from('legacy-doc'),
    } as any);

    expect(owned.source).toEqual(expect.objectContaining({
      fileExtension: '.doc',
      mimeType: 'application/msword',
    }));
  });

  it('refuses a source key outside the authenticated user path', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      source: { storageKey: 'resumes/compare/other-user/private.pdf' },
    }) });

    await expect(service.getSource('resume-1', userId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns local scores and actionable job gaps', async () => {
    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });
    expect(result.match.coverage).toBe(50);
    expect(result.aiContent.composite).toBe(78);
    expect(result.review.source).toBe('agent-session');
    expect(result.pending).toBe(true);
    expect(result.review.sessionId).toBe('review-1');
    expect(result.annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ section: 'skills', message: expect.stringContaining('AWS') }),
      expect.objectContaining({ quote: 'Results-driven', fix: expect.any(String) }),
    ]));
    expect(result.annotations).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ quote: 'Built APIs.' }),
    ]));
    expect(agent.beginReview).toHaveBeenCalled();
    expect(agent.review).not.toHaveBeenCalled();
  });

  it('saves agent-extracted text from an equivalent heading and drops text that is not in the file', async () => {
    const saved = {
      ...resume,
      summary: '',
      experience: [{ title: '', company: '' }],
      skills: [''],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
      },
      save: jest.fn().mockResolvedValue(undefined),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(saved) });
    parser.extractText.mockResolvedValue([
      'Alex Chen',
      'Engineering Description',
      'Designed distributed systems for billing.',
      'Engineer',
      'Example Co',
    ].join('\n'));
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'Backend engineer',
      result: {
        annotations: [{
          id: 'agent-1', section: 'summary', severity: 'warning',
          message: 'Name the system.', fix: 'Ask which system.', quote: 'Designed distributed systems for billing.',
        }],
        extracted: {
          summary: 'Designed distributed systems for billing. Led a team of 40.',
          experience: [{ title: 'Engineer', company: 'Example Co', achievements: ['Invented a 40% speedup.'] }],
        },
        absentSections: ['summary', 'skills', 'education'],
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(saved.summary).toBe('Designed distributed systems for billing.');
    expect(saved.experience).toEqual([expect.objectContaining({ title: 'Engineer', company: 'Example Co' })]);
    expect(JSON.stringify(saved.experience)).not.toContain('40%');
    expect(saved.save).toHaveBeenCalledTimes(1);
    expect(comments.details).toEqual(expect.objectContaining({ summary: saved.summary }));
    expect(comments.missingSections).toEqual(['skills', 'education']);
  });

  it('replaces unedited heuristic fields with agent extraction while preserving user-edited fields', async () => {
    const heuristicDoc = {
      ...resume,
      summary: 'Wrong partial heuristic summary',
      skills: ['BrokenSkill'],
      experience: [{ title: 'Mangled Location: Toronto', company: 'Client: X', achievements: [] }],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
        parseStatus: 'partial',
      },
      save: jest.fn().mockResolvedValue(undefined),
      markModified: jest.fn(),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(heuristicDoc) });
    parser.extractText.mockResolvedValue([
      'Alex Chen',
      'Engineering Description',
      'Designed distributed systems for billing.',
      'Technical Stack',
      'TypeScript, PostgreSQL',
      'Work History',
      'Staff Engineer | Example Co',
      'Shipped payment APIs.',
      'Publications',
      'Scaling Billing Queues, 2024',
    ].join('\n'));
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'Backend engineer',
      result: {
        annotations: [],
        extracted: {
          summary: 'Designed distributed systems for billing.',
          skills: ['TypeScript', 'PostgreSQL'],
          experience: [{ title: 'Staff Engineer', company: 'Example Co', achievements: ['Shipped payment APIs.'] }],
          customSections: [{ heading: 'Publications', items: ['Scaling Billing Queues, 2024'] }],
        },
        absentSections: ['education'],
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(heuristicDoc.summary).toBe('Designed distributed systems for billing.');
    expect(heuristicDoc.skills).toEqual(['TypeScript', 'PostgreSQL']);
    expect(heuristicDoc.experience).toEqual([
      expect.objectContaining({ title: 'Staff Engineer', company: 'Example Co' }),
    ]);
    expect((heuristicDoc as any).customSections).toEqual([
      { heading: 'Publications', items: ['Scaling Billing Queues, 2024'] },
    ]);
    expect(heuristicDoc.source.parseStatus).toBe('parsed');
    expect(comments.details).toEqual(expect.objectContaining({
      summary: 'Designed distributed systems for billing.',
      skills: ['TypeScript', 'PostgreSQL'],
      customSections: [{ heading: 'Publications', items: ['Scaling Billing Queues, 2024'] }],
    }));

    // Once user-edited, a later review must not overwrite manual edits.
    const editedDoc = {
      ...resume,
      summary: 'My manually edited summary',
      skills: ['CustomSkill'],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
        parseStatus: 'user_edited',
      },
      save: jest.fn().mockResolvedValue(undefined),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(editedDoc) });

    const afterEdit = await service.reviewComments('resume-1', userId, 'review-1');

    expect(editedDoc.summary).toBe('My manually edited summary');
    expect(editedDoc.skills).toEqual(['CustomSkill']);
    expect(editedDoc.save).not.toHaveBeenCalled();
    expect(afterEdit.details).toEqual({});
  });

  it('applies cached review details and missing sections directly in compare()', async () => {
    const saved = {
      ...resume,
      summary: '',
      skills: [],
      experience: [],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
        parseStatus: 'pending',
      },
      save: jest.fn().mockResolvedValue(undefined),
      markModified: jest.fn(),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(saved) });
    parser.extractText.mockResolvedValue('Alex Chen\nEngineering Description\nDesigned distributed systems for billing.');
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session',
        sessionId: 'cached-1',
        harness: 'opencode',
        modelAlias: 'automatic',
        annotations: [],
        extracted: { summary: 'Designed distributed systems for billing.' },
        absentSections: ['summary', 'skills'],
      },
    });

    const result = await service.compare('resume-1', userId, {});

    expect(result.pending).toBe(false);
    expect(result.details).toEqual({ summary: 'Designed distributed systems for billing.' });
    expect(result.ats.missingSections).toEqual(['skills']);
    expect(saved.summary).toBe('Designed distributed systems for billing.');
    expect(saved.save).toHaveBeenCalledTimes(1);
  });

  it('prefers agent extraction over stale heuristic fields when preparing correction facts', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      summary: 'Mangled heuristic summary',
      skills: ['BrokenSkill'],
      experience: [{ title: 'Broken', company: 'Heuristic Co', achievements: [] }],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
        parseStatus: 'partial',
      },
    }) });
    parser.extractText.mockResolvedValue([
      'Alex Chen',
      'Engineering Description',
      'Designed distributed systems for billing.',
      'Staff Engineer',
      'Example Co',
      'Shipped payment APIs.',
      'Publications',
      'Scaling Billing Queues, 2024',
    ].join('\n'));
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: {
        annotations: [],
        extracted: {
          summary: 'Designed distributed systems for billing.',
          experience: [{ title: 'Staff Engineer', company: 'Example Co', achievements: ['Shipped payment APIs.'] }],
          customSections: [{ heading: 'Publications', items: ['Scaling Billing Queues, 2024'] }],
        },
      },
    }) }) });
    aliases.resolveAutomaticForUser.mockResolvedValue({ model: 'nova', effort: 'low' });
    harness.startSession.mockResolvedValue({ id: 'session-3' });

    await service.prepareCorrection('resume-1', userId, 'classic');

    const facts = harness.startSession.mock.calls[0][1].candidateFacts as string;
    expect(facts).toContain('Designed distributed systems for billing.');
    expect(facts).toContain('Staff Engineer');
    expect(facts).toContain('Example Co');
    expect(facts).toContain('## Publications');
    expect(facts).toContain('Scaling Billing Queues, 2024');
    expect(facts).not.toContain('Mangled heuristic summary');
    expect(facts).not.toContain('Heuristic Co');
  });

  it('fills an empty experience list when a mongoose parent link points back at the list', async () => {
    const job: Record<string, unknown> = { title: '', company: '', achievements: [] };
    const experience: unknown[] = [job];
    job.parent = experience;
    const saved = {
      ...resume,
      summary: '',
      skills: [],
      experience,
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
      },
      save: jest.fn().mockResolvedValue(undefined),
    };
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(saved) });
    parser.extractText.mockResolvedValue([
      'Alex Chen',
      'Engineer at Example Co',
      'Designed billing services for the platform.',
    ].join('\n'));
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'Backend engineer',
      result: {
        annotations: [],
        extracted: {
          experience: [{ title: 'Engineer', company: 'Example Co', achievements: [] }],
        },
        absentSections: [],
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.status).toBe('completed');
    expect(saved.experience).toEqual([expect.objectContaining({ title: 'Engineer', company: 'Example Co' })]);
  });

  it('merges grounded review comments when the owner session completes', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'TypeScript and AWS required.',
      result: { annotations: [{
        id: 'agent-1', section: 'experience', severity: 'warning',
        message: 'Name the billing system.', fix: 'Say which system you built.', quote: 'Built APIs.',
      }] },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.status).toBe('completed');
    expect(comments.annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ quote: 'Built APIs.', message: 'Name the billing system.' }),
      expect.objectContaining({ section: 'skills', message: expect.stringContaining('AWS') }),
    ]));
  });

  it('returns the agent review job match when the session completes (JOB-161)', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'TypeScript and AWS required.',
      result: {
        annotations: [],
        match: {
          coverage: 64, explanation: 'Most required skills are evidenced.',
          matched: ['TypeScript'], missing: ['Docker'], keywordCount: 2,
        },
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.match).toEqual(expect.objectContaining({
      coverage: 64, missing: ['Docker'], preliminary: false,
    }));
    expect(comments.match?.explanation).toContain('64%');
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { 'comparisonHistory.$[entry].jobMatchScore': 64 } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
    const gap = comments.annotations?.find((a) => a.id === 'missing-job-skills');
    expect(gap?.message).toContain('Docker');
    expect(gap?.message).not.toContain('AWS');
  });

  it('records the agent job match on the history entry when the background review completes (JOB-161)', async () => {
    let onComplete: any;
    agent.beginReview.mockImplementationOnce(async (_input: any, options: any) => {
      onComplete = options.onComplete;
      return { pending: true, sessionId: 'review-1' };
    });

    const pending = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });
    expect(pending.pending).toBe(true);

    onComplete({ sessionId: 'review-1', match: { coverage: 81 }, annotations: [] });

    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { 'comparisonHistory.$[entry].jobMatchScore': 81 } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
  });

  it('uses a cached agent review job match in compare() (JOB-161)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'cached-2', harness: 'opencode', modelAlias: 'automatic',
        annotations: [],
        match: { coverage: 72, explanation: 'Agent match.', matched: ['TypeScript'], missing: [], keywordCount: 1 },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.match.coverage).toBe(72);
    expect(result.match.preliminary).toBe(false);
    expect(result.match.explanation).toContain('72%');
    expect(result.annotations.some((a) => a.id === 'missing-job-skills')).toBe(false);
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $push: { comparisonHistory: { $each: [expect.objectContaining({ sessionId: 'cached-2', jobMatchScore: 72 })], $slice: -500 } } },
    );
  });

  it('passes an agent coverage of 0 through compare() as a finished score (JOB-161)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'cached-0', harness: 'opencode', modelAlias: 'automatic',
        annotations: [],
        match: { coverage: 0, explanation: 'No overlap.', matched: [], missing: ['TypeScript'], keywordCount: 1 },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript required.' });

    expect(result.match).toEqual(expect.objectContaining({ coverage: 0, preliminary: false }));
  });

  it('marks the instant keyword match preliminary and never reports 0% when the job names no known skills (JOB-161)', async () => {
    const pending = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });
    expect(pending.match.preliminary).toBe(true);
    expect(resumeModel.updateOne.mock.calls[0][1].$push.comparisonHistory.$each[0]).toEqual(
      expect.objectContaining({ sessionId: 'review-1' }),
    );

    const unknown = await service.compare('resume-1', userId, {
      jobDescription: 'Warehouse associate. Lift boxes, keep the floor tidy, and greet visitors.',
    });
    expect(unknown.match.keywordCount).toBe(0);
    expect(unknown.match.coverage).toBeNull();
    expect(unknown.match.explanation).not.toContain('0%');
    expect(unknown.match.explanation).toBe('No recognized job skills were found in the job description to score against.');
  });

  it('does not turn a failed review into a comment list', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'failed', failureReason: 'INSUFFICIENT_GROUNDED_COMMENTS',
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments).toEqual({ status: 'failed', failureReason: 'INSUFFICIENT_GROUNDED_COMMENTS' });
    expect(comments.annotations).toBeUndefined();
  });

  it('reviews the complete source PDF when structured import lost the professional sections', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      summary: '',
      experience: [],
      skills: [],
      source: { storageKey: `resumes/compare/${userId}/original.pdf`, originalFilename: 'original.pdf' },
      save: jest.fn().mockResolvedValue(undefined),
    }) });

    await service.compare('resume-1', userId, { jobDescription: 'Kubernetes role' });

    expect(parser.extractText).toHaveBeenCalled();
    const second = await service.compare('resume-1', userId, { jobDescription: 'Kubernetes role' });
    expect(second.match.coverage).toBe(100);
    expect(aiContent.analyze).toHaveBeenCalledWith(expect.stringContaining('Software Engineer | Example Co'));
  });

  it('fails closed when an attached original cannot be extracted instead of scoring contact-only import fields', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume, summary: '', experience: [],
      source: { storageKey: `resumes/compare/${userId}/original.pdf`, originalFilename: 'original.pdf' },
    }) });
    parser.extractText.mockRejectedValueOnce(new Error('PDF extraction failed'));

    await expect(service.compare('resume-1', userId, { jobDescription: 'Cloud role' }))
      .rejects.toThrow('PDF extraction failed');
  });

  it('does not compare an AI harness-owned document', async () => {
    resumeModel.findOne.mockReturnValue({
      exec: () => Promise.resolve({ ...resume, creationMethod: 'ai_generated' }),
    });

    await expect(service.compare('resume-1', userId, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('starts a template session from the uploaded résumé and the latest review fixes', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      name: 'Backend résumé',
      source: { jobDescription: 'Backend engineer' },
    }) });
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: { annotations: [{ message: 'Vague', fix: 'Name the billing system.', quote: 'Built APIs.' }] },
    }) }) });
    aliases.resolveAutomaticForUser.mockResolvedValue({ model: 'nova', effort: 'low' });
    harness.startSession.mockResolvedValue({ id: 'session-1' });

    const prepared = await service.prepareCorrection('resume-1', userId, 'classic');

    expect(harness.startSession).toHaveBeenCalledWith(userId, expect.objectContaining({
      model: 'nova',
      effort: 'low',
      templateKey: 'classic',
      targetRole: 'Backend résumé',
      jobDescription: 'Backend engineer',
      candidateFacts: expect.stringContaining('Acme'),
    }));
    expect(harness.startSession.mock.calls[0][1].candidateAddendum).toBeUndefined();
    expect(harness.startSession.mock.calls[0][1].candidateFacts).not.toContain('profile above');
    expect(prepared.instruction).toContain('Name the billing system.');
    expect(prepared.session.id).toBe('session-1');
  });

  it('starts a corrected résumé from a real Mongoose document with saved experience entries (JOB-168)', async () => {
    // Live subdocuments link back to their parent array; walking them recursively
    // used to overflow the stack and turn POST /correct into a 500.
    const ResumeModel = mongoose.models.Job168Resume || mongoose.model('Job168Resume', ResumeSchema);
    const live = new ResumeModel({
      userId: new mongoose.Types.ObjectId(userId),
      name: 'Backend résumé',
      creationMethod: 'imported',
      fullName: 'Jordan Reyes',
      email: 'jordan@example.com',
      summary: 'Backend engineer building payment services.',
      skills: ['TypeScript'],
      experience: [{ title: 'Engineer', company: 'Acme', startDate: '2022-01', achievements: ['Built APIs.'] }],
      education: [{ degree: 'BSc', institution: 'Example University' }],
      source: { jobDescription: 'Backend engineer' },
    });
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(live) });
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: { annotations: [{ message: 'Vague', fix: 'Name the billing system.', quote: 'Built APIs.' }] },
    }) }) });
    aliases.resolveAutomaticForUser.mockResolvedValue({ model: 'nova', effort: 'low' });
    harness.startSession.mockResolvedValue({ id: 'session-168' });

    const prepared = await service.prepareCorrection('resume-1', userId);

    expect(prepared.session.id).toBe('session-168');
    expect(harness.startSession.mock.calls[0][1].candidateFacts).toContain('Acme');
    // Subdocument ids are not résumé text: no stray ObjectId bytes become "source" numbers.
    const text: string = (service as any).resumeText(live);
    expect(text).toContain('Built APIs.');
    expect(text.split(/\s+/).filter((token) => /^\d+$/.test(token))).toEqual([]);
  });

  it('uses the original file when the saved résumé has no biographical details', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      fullName: '',
      email: '',
      summary: '',
      skills: [],
      experience: [],
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
      },
    }) });
    parser.extractText.mockResolvedValue('Alex Chen\nalex@example.com\nEngineer\nExample Co\nToronto\nShipped billing.');
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: {
        annotations: [{ message: 'Vague', fix: 'Name the billing system.', quote: 'Built APIs.' }],
        extracted: {
          fullName: 'Alex Chen',
          email: 'alex@example.com',
          summary: 'Raised revenue 400% with a new market.',
          experience: [{ title: 'Engineer', company: 'Example Co', location: 'Toronto', achievements: ['Shipped billing.'] }],
        },
      },
    }) }) });
    aliases.resolveAutomaticForUser.mockResolvedValue({ model: 'nova', effort: 'low' });
    harness.startSession.mockResolvedValue({ id: 'session-2' });

    await service.prepareCorrection('resume-1', userId, 'classic');

    const facts = harness.startSession.mock.calls[0][1].candidateFacts as string;
    expect(parser.heuristicParse).not.toHaveBeenCalled();
    expect(facts).toContain('Alex Chen');
    expect(facts).toContain('alex@example.com');
    expect(facts).toContain('Example Co');
    expect(facts).toContain('Toronto');
    expect(facts).toContain('Shipped billing.');
    expect(facts).not.toContain('400%');
    expect(facts).not.toContain('Jordan Reyes');
  });

  it('does not generate from a review of a different job', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      source: { jobDescription: 'New role' },
    }) });
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: { annotations: [{ fix: 'Name the billing system.' }], extracted: { summary: 'Old summary.' } },
    }) }) });

    await expect(service.prepareCorrection('resume-1', userId, 'classic')).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.startSession).not.toHaveBeenCalled();
  });

  it('does not start a corrected résumé when the original file cannot be read', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
      ...resume,
      summary: '',
      source: {
        storageKey: `resumes/compare/${userId}/original.pdf`,
        originalFilename: 'resume.pdf',
        jobDescription: 'Backend engineer',
      },
    }) });
    parser.extractText.mockRejectedValueOnce(new Error('PDF extraction failed'));
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
      jobText: 'Backend engineer',
      result: { extracted: { summary: 'Designed distributed systems for billing.' }, annotations: [] },
    }) }) });

    await expect(service.prepareCorrection('resume-1', userId, 'classic')).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.startSession).not.toHaveBeenCalled();
  });

  it('does not start a corrected résumé before a comparison exists', async () => {
    reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => null }) });

    await expect(service.prepareCorrection('resume-1', userId, 'classic')).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.startSession).not.toHaveBeenCalled();
  });

  it('does not expose another user\'s imported resume', async () => {
    resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(null) });

    await expect(service.compare('resume-1', userId, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('takes the ATS and AI-content scores from a finished agent review and records them (JOB-167)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'cached-ats', harness: 'opencode', modelAlias: 'automatic',
        annotations: [],
        ats: { score: 62, findings: [], deductions: [
          { issue: 'Two-column layout', points: 20 },
          { issue: 'Contact details only in footer', points: 18 },
        ] },
        aiContent: { score: 71, passages: [{ quote: 'Results-driven', reason: 'stock phrase' }] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.ats.score).toBe(62);
    expect(result.ats.preliminary).toBe(false);
    expect(result.ats.explanation).toContain('62%');
    expect(result.ats.explanation).toContain('Two-column layout');
    expect(result.aiContent.composite).toBe(71);
    expect(result.aiContent.preliminary).toBe(false);
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $push: { comparisonHistory: { $each: [expect.objectContaining({ sessionId: 'cached-ats', atsScore: 62, contentScore: 71 })], $slice: -500 } } },
    );
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: expect.objectContaining({ 'comparisonHistory.$[entry].atsScore': 62, 'comparisonHistory.$[entry].contentScore': 71 }) },
      { arrayFilters: [{ 'entry.sessionId': 'cached-ats' }] },
    );
  });

  it('marks ATS and AI-content scores preliminary while the review runs and sends content signals to it (JOB-167)', async () => {
    const pending = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(pending.ats.preliminary).toBe(true);
    expect(pending.aiContent.preliminary).toBe(true);
    expect(agent.beginReview).toHaveBeenCalledWith(
      expect.objectContaining({ contentSignals: expect.objectContaining({ stockPhrases: expect.anything() }) }),
      expect.anything(),
    );
  });

  it('keeps the deterministic ATS score for a legacy agent result without deductions (JOB-167)', async () => {
    const deterministic = new AtsParseabilityService().check({ structured: resume as any }).score;
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'legacy-ats', harness: 'opencode', modelAlias: 'automatic',
        annotations: [], ats: { score: 100, findings: [] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(deterministic).toBeLessThan(100);
    expect(result.ats.score).toBe(deterministic);
    expect(result.ats.preliminary).toBe(true);
  });

  it('returns final ATS and AI-content scores from a completed review and records them on the history entry (JOB-167)', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed',
      jobText: 'TypeScript and AWS required.',
      result: {
        annotations: [],
        match: { coverage: 64, explanation: 'Most required skills are evidenced.', matched: ['TypeScript'], missing: ['Docker'], keywordCount: 2 },
        ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', points: 20 }] },
        aiContent: { score: 71, passages: [{ quote: 'Results-driven engineer', reason: 'Stock opener.' }] },
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.ats).toEqual(expect.objectContaining({ score: 62, preliminary: false, missingSections: expect.any(Array) }));
    expect(comments.aiContent).toEqual(expect.objectContaining({ composite: 71, preliminary: false }));
    expect(comments.aiContent?.passages).toEqual([{ quote: 'Results-driven engineer', reason: 'Stock opener.' }]);
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: {
        'comparisonHistory.$[entry].jobMatchScore': 64,
        'comparisonHistory.$[entry].atsScore': 62,
        'comparisonHistory.$[entry].contentScore': 71,
      } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
  });

  it('returns the agent ATS with its missing-sections notice once the review is final (JOB-167)', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed', jobText: 'TypeScript and AWS required.',
      result: {
        annotations: [], absentSections: ['education'],
        ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', points: 20 }] },
      },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.ats?.explanation).toContain('Missing sections: Education.');
    expect(comments.ats?.missingSections).toEqual(['education']);
  });

  it('omits the ATS score from review comments while the agent ATS is not final (JOB-167)', async () => {
    reviews.findOne.mockReturnValue({ exec: async () => ({
      status: 'completed', jobText: 'TypeScript and AWS required.',
      result: { annotations: [], ats: { score: 62, findings: [] } },
    }) });

    const comments = await service.reviewComments('resume-1', userId, 'review-1');

    expect(comments.ats).toBeUndefined();
  });

  it('lists only the agent deductions as ATS findings once the review is final (JOB-167)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'cached-findings', harness: 'opencode', modelAlias: 'automatic',
        annotations: [],
        ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', quote: 'Skills', points: 20 }] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.ats.findings).toEqual([{
      code: 'AGENT_ATS_1', severity: 'warning', message: 'Two-column layout',
      fix: 'Make this readable to an ATS parser.', quote: 'Skills',
    }]);
  });

  it('keeps a score that finished before its history entry landed (JOB-167)', async () => {
    let onComplete: any;
    agent.beginReview.mockImplementationOnce(async (_input: any, options: any) => {
      onComplete = options.onComplete;
      return { pending: true, sessionId: 'review-1' };
    });
    const log: string[] = [];
    let landEntry!: () => void;
    resumeModel.updateOne
      .mockImplementationOnce(() => new Promise((resolve) => {
        landEntry = () => { log.push('history entry landed'); resolve({ modifiedCount: 1 }); };
      }))
      .mockImplementationOnce(async () => { log.push('score set before entry landed'); return { modifiedCount: 1 }; })
      .mockImplementationOnce(async () => { log.push('score set after entry landed'); return { modifiedCount: 1 }; });

    const pending = service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });
    await new Promise((resolve) => setImmediate(resolve));
    onComplete({ sessionId: 'review-1', ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', points: 20 }] }, annotations: [] });
    landEntry();
    await pending;

    expect(log).toEqual(['score set before entry landed', 'history entry landed', 'score set after entry landed']);
    expect(resumeModel.updateOne).toHaveBeenLastCalledWith(
      expect.anything(),
      { $set: { 'comparisonHistory.$[entry].atsScore': 62 } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
  });

  it('records a pending review that completed without a callback attached (JOB-167)', async () => {
    reviews.findOne.mockReturnValueOnce({ exec: async () => ({
      status: 'completed',
      result: { sessionId: 'review-1', ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', points: 20 }] } },
    }) });

    const pending = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(pending.pending).toBe(true);
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { 'comparisonHistory.$[entry].atsScore': 62 } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
  });

  it('records a review that finishes synchronously inside beginReview without a ReferenceError (JOB-167)', async () => {
    agent.beginReview.mockImplementationOnce(async (_input: any, options: any) => {
      options.onComplete({ sessionId: 'review-1', ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', points: 20 }] }, annotations: [] });
      return { pending: true, sessionId: 'review-1' };
    });

    await expect(service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' }))
      .resolves.toEqual(expect.objectContaining({ pending: true }));
    expect(resumeModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { 'comparisonHistory.$[entry].atsScore': 62 } },
      { arrayFilters: [{ 'entry.sessionId': 'review-1' }] },
    );
  });

  it('drops deterministic ATS annotations once the agent ATS is final, even with no deductions (JOB-167)', async () => {
    const deterministicCodes = new AtsParseabilityService().check({ structured: resume as any }).findings.map((finding) => finding.code);
    expect(deterministicCodes.length).toBeGreaterThan(0);
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'clean-ats', harness: 'opencode', modelAlias: 'automatic',
        annotations: [], ats: { score: 100, findings: [], deductions: [] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.annotations.filter((annotation) => deterministicCodes.includes(annotation.id))).toEqual([]);
  });

  it('annotates a final agent ATS deduction with its quote (JOB-167)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'quoted-ats', harness: 'opencode', modelAlias: 'automatic',
        annotations: [], ats: { score: 62, findings: [], deductions: [{ issue: 'Two-column layout', quote: 'Skills', points: 20 }] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'AGENT_ATS_1', message: 'Two-column layout', quote: 'Skills' }),
    ]));
  });

  it('files an agent ATS deduction under the section its wording names (JOB-167)', async () => {
    agent.beginReview.mockResolvedValueOnce({
      pending: false,
      result: {
        source: 'agent-session', sessionId: 'sectioned-ats', harness: 'opencode', modelAlias: 'automatic',
        annotations: [], ats: { score: 75, findings: [], deductions: [
          { issue: 'Contact details only in the page header', points: 10 },
          { issue: 'Missing dates in work history', points: 5 },
        ] },
      },
    });

    const result = await service.compare('resume-1', userId, { jobDescription: 'TypeScript and AWS required.' });

    expect(result.annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'AGENT_ATS_1', section: 'personal' }),
      expect.objectContaining({ id: 'AGENT_ATS_2', section: 'experience' }),
    ]));
  });

  describe('Keep my layout (JOB-170)', () => {
    const originalPath = `resumes/compare/${userId}/original.pdf`;
    const layout = { source: 'pdf', columns: 1, sections: ['Experience', 'Skills'] };
    const template = { key: 'original-layout', name: 'Keep my layout' };
    const readLayout = readOriginalLayout as unknown as jest.Mock;
    const checkLayout = reproducibility as unknown as jest.Mock;
    const buildTemplate = layoutTemplate as unknown as jest.Mock;

    beforeEach(() => {
      readLayout.mockReset();
      checkLayout.mockReset();
      buildTemplate.mockReset();
      readLayout.mockResolvedValue(layout);
      checkLayout.mockReturnValue({ ok: true });
      buildTemplate.mockReturnValue(template);
      resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({
        ...resume,
        source: { storageKey: originalPath, originalFilename: 'original.pdf', jobDescription: 'Backend engineer' },
      }) });
      reviews.findOne.mockReturnValue({ sort: () => ({ exec: async () => ({
        jobText: 'Backend engineer',
        result: { annotations: [] },
      }) }) });
      aliases.resolveAutomaticForUser.mockResolvedValue({ model: 'nova', effort: 'low' });
      harness.startSession.mockResolvedValue({ id: 'session-layout' });
    });

    it('is unavailable without an uploaded original', async () => {
      resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve({ ...resume }) });

      await expect((service as any).originalLayout('resume-1', userId)).resolves.toEqual({
        available: false,
        reason: 'Keep my layout needs your original résumé file. Upload it as a PDF or DOCX to use it.',
      });
      expect(readLayout).not.toHaveBeenCalled();
    });

    it('is unavailable with the reason a two-column original cannot be rebuilt', async () => {
      checkLayout.mockReturnValue({ ok: false, reason: 'Two-column layouts cannot be rebuilt yet.' });

      await expect((service as any).originalLayout('resume-1', userId)).resolves.toEqual({
        available: false,
        reason: 'Two-column layouts cannot be rebuilt yet.',
      });
    });

    it('is available with the original sections for a rebuildable layout', async () => {
      await expect((service as any).originalLayout('resume-1', userId)).resolves.toEqual({
        available: true,
        sections: ['Experience', 'Skills'],
      });
    });

    it('reads the layout from the original bytes without a text parse', async () => {
      parser.extractText.mockClear();

      await expect((service as any).originalLayout('resume-1', userId)).resolves.toEqual({
        available: true,
        sections: ['Experience', 'Skills'],
      });
      expect(readLayout).toHaveBeenCalledWith({ filename: 'original.pdf', bytes: Buffer.from('%PDF-preview') });
      expect(parser.extractText).not.toHaveBeenCalled();
    });

    it('is not found for a résumé that belongs to another user', async () => {
      resumeModel.findOne.mockReturnValue({ exec: () => Promise.resolve(null) });

      await expect((service as any).originalLayout('resume-1', userId)).rejects.toBeInstanceOf(NotFoundException);
      expect(readLayout).not.toHaveBeenCalled();
    });

    it('is unavailable with a generic reason when the original cannot be read', async () => {
      readLayout.mockRejectedValueOnce(new Error('zip bomb detected'));

      await expect((service as any).originalLayout('resume-1', userId)).resolves.toEqual({
        available: false,
        reason: 'We could not read the layout of your original résumé. Pick one of the templates instead.',
      });
    });

    it('starts the correction in a template rebuilt from the original layout', async () => {
      const prepared = await service.prepareCorrection('resume-1', userId, 'original-layout');

      expect(buildTemplate).toHaveBeenCalledWith(layout);
      expect(harness.startSession).toHaveBeenCalledWith(userId, expect.objectContaining({
        templateKey: 'original-layout',
        layoutTemplate: template,
      }));
      expect(prepared.session.id).toBe('session-layout');
    });

    it('does not start a correction when the original layout cannot be rebuilt', async () => {
      checkLayout.mockReturnValue({ ok: false, reason: 'Two-column layouts cannot be rebuilt yet.' });

      await expect(service.prepareCorrection('resume-1', userId, 'original-layout'))
        .rejects.toThrow(new BadRequestException('Two-column layouts cannot be rebuilt yet.'));
      expect(harness.startSession).not.toHaveBeenCalled();
    });

    it('does not read the original layout for a catalogue template', async () => {
      await service.prepareCorrection('resume-1', userId, 'modern-sans');

      expect(readLayout).not.toHaveBeenCalled();
      expect(harness.startSession.mock.calls[0][1].layoutTemplate).toBeUndefined();
    });
  });
});
