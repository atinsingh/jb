import { ResumeHarnessController } from '../resume-harness.controller';

describe('ResumeHarnessController GET sessions/:id/docx', () => {
  it('passes the signed-in user and session to the service and returns the Word file', async () => {
    const service: any = { getDocx: jest.fn(async () => 'UEsDBA==') };
    const controller = new ResumeHarnessController(service, {} as any, {} as any);

    await expect(
      controller.docx({ user: { id: 'u1' } }, 'sess-1'),
    ).resolves.toEqual({ docxBase64: 'UEsDBA==' });
    expect(service.getDocx).toHaveBeenCalledWith('u1', 'sess-1');
  });

  it('returns no file when the session has no Word file to serve', async () => {
    const service: any = { getDocx: jest.fn(async () => null) };
    const controller = new ResumeHarnessController(service, {} as any, {} as any);

    await expect(
      controller.docx({ user: { id: 'u1' } }, 'latex-sess'),
    ).resolves.toEqual({ docxBase64: null });
  });
});
