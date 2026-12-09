import { ResumeComparisonController } from './resume-comparison.controller';
import { ResumeComparisonService } from './resume-comparison.service';

describe('ResumeComparisonController', () => {
  it('has no wait-game "bites" route or service method (JOB-169)', () => {
    const routes = Object.getOwnPropertyNames(ResumeComparisonController.prototype)
      .map((name) => Reflect.getMetadata('path', (ResumeComparisonController.prototype as any)[name]))
      .filter(Boolean);
    expect(routes).toContain(':id/compare');
    expect(routes.some((route) => String(route).includes('bites'))).toBe(false);
    expect((ResumeComparisonService.prototype as any).waitBites).toBeUndefined();
  });

  it('passes the authenticated user to the imported-resume comparison service', async () => {
    const expected = { resumeId: 'resume-1', annotations: [] };
    const service = { compare: jest.fn().mockResolvedValue(expected) };
    const controller = new ResumeComparisonController(service as unknown as ResumeComparisonService);

    await expect(
      controller.compare(
        'resume-1',
        { jobDescription: 'TypeScript and AWS' },
        { user: { _id: { toString: () => 'user-1' } } },
      ),
    ).resolves.toBe(expected);
    expect(service.compare).toHaveBeenCalledWith('resume-1', 'user-1', {
      jobDescription: 'TypeScript and AWS',
    });
  });

  it('passes the authenticated user and session to the review read', async () => {
    const service = { compare: jest.fn(), reviewComments: jest.fn().mockResolvedValue({ status: 'active' }) };
    const controller = new ResumeComparisonController(service as unknown as ResumeComparisonService);

    await expect(controller.review(
      'resume-1',
      'session-1',
      { user: { _id: { toString: () => 'user-1' } } },
    )).resolves.toEqual({ status: 'active' });
    expect(service.reviewComments).toHaveBeenCalledWith('resume-1', 'user-1', 'session-1');
  });

  it('passes the authenticated user to the original-layout check (JOB-170)', async () => {
    const expected = { available: true, sections: ['Experience'] };
    const service = { originalLayout: jest.fn().mockResolvedValue(expected) };
    const controller = new ResumeComparisonController(service as unknown as ResumeComparisonService);

    await expect((controller as any).originalLayout(
      'resume-1',
      { user: { _id: { toString: () => 'user-1' } } },
    )).resolves.toBe(expected);
    expect(service.originalLayout).toHaveBeenCalledWith('resume-1', 'user-1');
  });
});
