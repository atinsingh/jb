import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { SandboxService } from '../sandbox/sandbox.service';
import {
  DOCX_BASE_PATH,
  DOCX_BUILD_COMMAND,
  DOCX_OPEN_COMMAND,
  DOCX_OUTPUT_PATH,
  DOCX_SOURCE_PATH,
} from './docx-source';

/** Paths the harness and the compiler agree on; also stated in AGENTS.md. */
export const TEX_PATH = 'resume.tex';
export const PDF_PATH = 'build/resume.pdf';
export const BUILD_COMMAND =
  'latexmk -pdf -interaction=nonstopmode -halt-on-error -outdir=build resume.tex';

const OPEN_FAILED =
  'We could not open your original résumé. Upload the Word version, or pick a template.';

export interface CompileResult {
  ok: boolean;
  /** Compiler output, trimmed to what is useful to feed back to the harness. */
  log: string;
  /** Base64 PDF when the compile succeeded. */
  pdfBase64: string;
  /** Base64 Word file, present for a Word session that compiled. */
  docxBase64?: string;
}

/**
 * Compiles the resume inside the session's own sandbox.
 *
 * It runs where the harness runs on purpose: the harness must be able to see
 * and fix its own build errors, and a compiler living elsewhere would only be
 * able to report a failure back to the user.
 *
 * On failure the log is returned rather than thrown. The caller feeds it to the
 * harness for a self-correction turn — a LaTeX error is a normal step in
 * writing LaTeX, not a failed request.
 */
@Injectable()
export class LatexService {
  private readonly logger = new Logger(LatexService.name);

  constructor(private readonly sandbox: SandboxService) {}

  async compile(sandboxId: string, baseDocx?: Buffer): Promise<CompileResult> {
    if (baseDocx) return this.compileWord(sandboxId, baseDocx);
    const result = await this.sandbox.exec(
      sandboxId,
      ['sh', '-lc', BUILD_COMMAND],
      { timeoutSeconds: 180 },
    );

    if (result.exitCode !== 0) {
      return {
        ok: false,
        log: this.relevantErrors(`${result.stdout}\n${result.stderr}`),
        pdfBase64: '',
      };
    }

    const pdfBase64 = await this.sandbox.readFileBase64(sandboxId, PDF_PATH);
    if (!pdfBase64) {
      // latexmk can exit 0 having skipped the build (e.g. nothing to do after a
      // failed earlier run left stale aux files). Treat a missing PDF as a
      // failure so the harness gets a chance to fix it.
      return {
        ok: false,
        log: `${BUILD_COMMAND} exited 0 but ${PDF_PATH} is missing.`,
        pdfBase64: '',
      };
    }

    return { ok: true, log: '', pdfBase64 };
  }

  /**
   * A Word session. The sandbox script writes the DOCX and its PDF from the
   * Word base and the text view, so both outputs come from one build.
   */
  private async compileWord(sandboxId: string, baseDocx: Buffer): Promise<CompileResult> {
    await this.sandbox.writeFiles(sandboxId, [{ path: DOCX_BASE_PATH, bytes: baseDocx }]);
    const result = await this.sandbox.exec(
      sandboxId,
      ['sh', '-lc', DOCX_BUILD_COMMAND],
      { timeoutSeconds: 180 },
    );
    if (result.exitCode !== 0) {
      return {
        ok: false,
        log: (result.stderr || result.stdout || '').slice(-4000),
        pdfBase64: '',
      };
    }

    const pdfBase64 = await this.sandbox.readFileBase64(sandboxId, PDF_PATH);
    const docxBase64 = await this.sandbox.readFileBase64(sandboxId, DOCX_OUTPUT_PATH);
    if (!pdfBase64 || !docxBase64) {
      const missing = pdfBase64 ? DOCX_OUTPUT_PATH : PDF_PATH;
      return {
        ok: false,
        log: `${DOCX_BUILD_COMMAND} exited 0 but ${missing} is missing.`,
        pdfBase64: '',
      };
    }
    return { ok: true, log: '', pdfBase64, docxBase64 };
  }

  /**
   * Turns the candidate's uploaded PDF or DOCX into a Word base and a text view.
   * Exit 3 means the file cannot be edited, and its stderr is written for the candidate.
   */
  async openOriginal(
    sandboxId: string,
    original: { filename: string; bytes: Buffer },
  ): Promise<{ base: Buffer; source: string }> {
    const ext = /\.(pdf|docx)$/i.exec(original.filename)?.[1]?.toLowerCase();
    if (!ext) {
      throw new BadRequestException('Keep my layout needs a PDF or DOCX résumé.');
    }
    await this.sandbox.writeFiles(sandboxId, [
      { path: `upload.${ext}`, bytes: original.bytes },
    ]);
    const result = await this.sandbox.exec(
      sandboxId,
      ['sh', '-lc', `${DOCX_OPEN_COMMAND} upload.${ext}`],
      { timeoutSeconds: 180 },
    );
    if (result.exitCode === 3) {
      throw new BadRequestException(result.stderr?.trim() || OPEN_FAILED);
    }
    if (result.exitCode !== 0) {
      this.logger.warn(
        `Original résumé could not be opened (exit ${result.exitCode}): ${(result.stderr || '').slice(-1000)}`,
      );
      throw new BadRequestException(OPEN_FAILED);
    }

    const baseBase64 = await this.sandbox.readFileBase64(sandboxId, DOCX_BASE_PATH);
    const source = await this.sandbox.readFile(sandboxId, DOCX_SOURCE_PATH);
    if (!baseBase64 || source === null) throw new BadRequestException(OPEN_FAILED);
    return { base: Buffer.from(baseBase64, 'base64'), source };
  }

  /**
   * TeX logs are mostly noise. Keep the error lines and their context — that is
   * what a harness can act on, and it keeps the self-correction prompt small.
   */
  private relevantErrors(log: string): string {
    const lines = log.split('\n');
    const kept: string[] = [];
    lines.forEach((line, i) => {
      if (/^!|^l\.\d+|LaTeX Error|Emergency stop|Undefined control sequence/.test(line)) {
        kept.push(...lines.slice(i, i + 4));
      }
    });
    const text = (kept.length ? kept : lines.slice(-40)).join('\n');
    return text.slice(0, 4000);
  }
}
