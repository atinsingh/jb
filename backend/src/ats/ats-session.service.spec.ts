import { AtsSessionService } from './ats-session.service';

describe('AtsSessionService', () => {
  const userId = '507f1f77bcf86cd799439011';
  const wordText = [
    '# Candidate résumé (line numbers are for editing)',
    'p7 (bullet): [[1]]Acme Corp[[tab]][[2]]2020 – 2024',
    'p8 (bullet): Built billing APIs.',
  ].join('\n');

  function setup(resume: Record<string, unknown>) {
    const row = {
      _id: 'ats-1',
      resumeSessionId: 'resume-1',
      sourceRevision: 2,
      jobDescription: 'Backend engineer',
      status: 'ready',
      harness: 'opencode',
      save: jest.fn().mockResolvedValue(undefined),
    };
    const atsModel = { findOne: jest.fn(() => ({ exec: async () => row })) };
    const resumeModel = { findOne: jest.fn(() => ({ exec: async () => ({ _id: 'resume-1', status: 'active', sandboxId: 'sandbox-1', revision: 2, harness: 'opencode', ...resume }) })) };
    const adapter = { analyze: jest.fn().mockResolvedValue({ semanticMatch: 0.5, subScores: {}, keywordGaps: [], injectableKeywords: [], suggestions: [] }) };
    const budget = { withCandidateLease: jest.fn((_user: string, _op: string, _opts: unknown, fn: (access: unknown, tags: unknown) => unknown) => fn({ apiKey: 'key' }, [])) };
    const aliases = { resolveAutomaticForUser: jest.fn().mockResolvedValue({ alias: 'automatic', model: 'nova', effort: 'low' }) };
    const service = new AtsSessionService(atsModel as any, resumeModel as any, adapter as any, budget as any, aliases as any);
    return { service, adapter };
  }

  it('scores a Word session from plain text, not the numbered resume.txt markers (JOB-170)', async () => {
    const { service, adapter } = setup({ latex: wordText, baseDocxKey: 'resumes/docx/base.docx' });

    await service.run(userId, 'ats-1');

    const latex: string = adapter.analyze.mock.calls[0][0].latex;
    expect(latex).toContain('Acme Corp');
    expect(latex).toContain('Built billing APIs.');
    expect(latex).not.toContain('[[');
    expect(latex).not.toMatch(/^p\d+ \(/m);
  });

  it('keeps sending the LaTeX source unchanged for a LaTeX session', async () => {
    const latex = '\\section{Experience}\\textbf{Acme Corp}';
    const { service, adapter } = setup({ latex });

    await service.run(userId, 'ats-1');

    expect(adapter.analyze.mock.calls[0][0].latex).toBe(latex);
  });
});
