import { BadRequestException } from '@nestjs/common';
import { LatexService } from '../latex/latex.service';
import { DOCX_BUILD_COMMAND } from '../latex/docx-source';

describe('LatexService — Word layout', () => {
  const sandbox: any = {};
  let service: LatexService;

  beforeEach(() => {
    sandbox.writeFiles = jest.fn(async () => undefined);
    sandbox.exec = jest.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    sandbox.readFile = jest.fn(async () => 'p1 (heading): Jordan Reyes');
    sandbox.readFileBase64 = jest.fn(async (_id: string, path: string) =>
      path === 'build/resume.pdf' ? 'JVBER' : 'UEsDBA==',
    );
    service = new LatexService(sandbox);
  });

  it('writes base.docx back, builds, and returns the PDF and DOCX together', async () => {
    const base = Buffer.from('ORIGINAL-DOCX');
    const result = await service.compile('sbx-1', base);

    expect(sandbox.writeFiles).toHaveBeenCalledWith('sbx-1', [
      { path: 'base.docx', bytes: base },
    ]);
    expect(sandbox.exec).toHaveBeenCalledWith(
      'sbx-1',
      ['sh', '-lc', DOCX_BUILD_COMMAND],
      expect.objectContaining({ timeoutSeconds: 180 }),
    );
    expect(result).toEqual({ ok: true, log: '', pdfBase64: 'JVBER', docxBase64: 'UEsDBA==' });
  });

  it('returns the build error, trimmed, when the Word build fails', async () => {
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'resume.txt line 3: unknown paragraph p9',
    });

    const result = await service.compile('sbx-1', Buffer.from('x'));

    expect(result.ok).toBe(false);
    expect(result.log).toContain('unknown paragraph p9');
  });

  it('opens an uploaded PDF or DOCX and reads back the Word base and the text view', async () => {
    const opened = await service.openOriginal('sbx-1', {
      filename: 'My CV.DOCX',
      bytes: Buffer.from('UPLOAD'),
    });

    expect(sandbox.writeFiles).toHaveBeenCalledWith('sbx-1', [
      { path: 'upload.docx', bytes: Buffer.from('UPLOAD') },
    ]);
    expect(sandbox.exec).toHaveBeenCalledWith(
      'sbx-1',
      ['sh', '-lc', 'python /opt/jobocate/jobocate_docx.py open upload.docx'],
      expect.objectContaining({ timeoutSeconds: 180 }),
    );
    expect(opened.base.toString()).toBe(Buffer.from('UEsDBA==', 'base64').toString());
    expect(opened.source).toBe('p1 (heading): Jordan Reyes');
  });

  it('refuses a file that is neither a PDF nor a DOCX', async () => {
    await expect(
      service.openOriginal('sbx-1', { filename: 'cv.txt', bytes: Buffer.from('x') }),
    ).rejects.toThrow('Keep my layout needs a PDF or DOCX résumé.');
    expect(sandbox.exec).not.toHaveBeenCalled();
  });

  it('shows the candidate the sentence the open script gives when it cannot edit the file', async () => {
    sandbox.exec.mockResolvedValueOnce({
      exitCode: 3,
      stdout: '',
      stderr: 'This PDF is a scan, so its layout cannot be kept.\n',
    });

    const failure = service.openOriginal('sbx-1', {
      filename: 'cv.pdf',
      bytes: Buffer.from('x'),
    });
    await expect(failure).rejects.toBeInstanceOf(BadRequestException);
    await expect(failure).rejects.toThrow('This PDF is a scan, so its layout cannot be kept.');
  });

  it('gives a generic message when opening fails for any other reason', async () => {
    sandbox.exec.mockResolvedValueOnce({ exitCode: 2, stdout: '', stderr: 'Traceback ...' });

    await expect(
      service.openOriginal('sbx-1', { filename: 'cv.docx', bytes: Buffer.from('x') }),
    ).rejects.toThrow(
      'We could not open your original résumé. Upload the Word version, or pick a template.',
    );
  });
});
