import { findFiller } from './content-guard';

/** Files in the sandbox workspace for a Word session. */
export const DOCX_SOURCE_PATH = 'resume.txt';
export const DOCX_BASE_PATH = 'base.docx';
export const DOCX_OUTPUT_PATH = 'build/resume.docx';
export const DOCX_BUILD_COMMAND = 'python /opt/jobocate/jobocate_docx.py build';
/** Turns an uploaded PDF or DOCX into base.docx and resume.txt. */
export const DOCX_OPEN_COMMAND = 'python /opt/jobocate/jobocate_docx.py open';
export const DOCX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface ParagraphLine {
  /** `pN` number from the file, absent on `new like pN:` lines. */
  id?: string;
  /** Added in an earlier turn: a `new like pN:` line. */
  added: boolean;
  text: string;
  raw: string;
}

function cleanText(body: string): string {
  return body
    .replace(/\[\[(?:tab|br)\]\]/g, ' ')
    .replace(/\[\[obj\d+:([^\]]*)\]\]/g, '$1')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Non-comment, non-blank lines of resume.txt, without their prefixes. */
function paragraphLines(source: string): ParagraphLine[] {
  const lines: ParagraphLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const prefix = /^\s*(?:(p\d+)|new like p\d+)(?:\s*\([^)]*\))?\s*:\s?/.exec(raw);
    const body = prefix ? raw.slice(prefix[0].length) : raw;
    lines.push({ id: prefix?.[1], added: /^\s*new like /.test(raw), text: cleanText(body), raw: raw.trim() });
  }
  return lines;
}

/** The résumé text the candidate reads: one line per paragraph, no markup. */
export function docxPlainText(source: string): string {
  return paragraphLines(source)
    .map((line) => line.text)
    .filter(Boolean)
    .join('\n');
}

/**
 * Whether two text views hold the same words, ignoring each line's bracketed
 * kind note and trailing spaces. The kind note only describes the line.
 */
export function sameDocxWords(before: string, after: string): boolean {
  const words = (source: string) =>
    source
      .replace(/^([ \t]*(?:new like )?p\d+)[ \t]*\([^)]*\)/gm, '$1')
      .replace(/[ \t\r]+$/gm, '')
      .trim();
  return words(before) === words(after);
}

/**
 * Paragraphs that vanished without the instruction asking for a removal.
 *
 * A forbidden removal allows no losses. Otherwise a few lost lines are ordinary
 * editing. A removal the instruction names may take a few lines, and may take
 * most of the document only when it names its scope. Returns each missing line
 * as it was: a numbered `pN` line still points into the Word base, so putting
 * it back restores its formatting. An added `new like` line is missing when
 * its text is gone and nothing replaces it.
 */
export function droppedLines(before: string, after: string, instruction: string): string[] {
  const beforeLines = paragraphLines(before);
  const afterLines = paragraphLines(after);
  const numbered = beforeLines.filter((line) => line.id);
  const kept = new Set(afterLines.map((line) => line.id));
  const missing = numbered.filter((line) => !kept.has(line.id));
  const added = beforeLines.filter((line) => line.added);
  const afterTexts = new Set(afterLines.map((line) => line.text));
  const addedAfter = afterLines.filter((line) => line.added).length;
  const gone = added
    .filter((line) => !afterTexts.has(line.text))
    .slice(0, Math.max(0, added.length - addedAfter));
  const lost = [...missing, ...gone];

  const forbidsRemoval = /\bdo not\b[^.\n]*\bremove\b/i.test(instruction);
  const allowance = forbidsRemoval ? 0 : Math.max(3, 0.15 * numbered.length);
  if (lost.length <= allowance) return [];
  const removal =
    !forbidsRemoval &&
    /\b(remove|delete|drop|cut|shorten|shorter|trim|condense|one[- ]page|fewer)\b/i.test(instruction);
  const scoped = /\b(page|pages|half|most|everything|all)\b/i.test(instruction);
  if (removal && (lost.length <= (numbered.length + added.length) / 2 || scoped)) return [];
  return lost.map((line) => line.raw);
}

/**
 * Filler the model invented in a Word session. Text the candidate already
 * wrote in the original is theirs, so it is never reported.
 */
export function docxContentProblems(source: string, original: string): string[] {
  const originalText = docxPlainText(original);
  const messages = findFiller(docxPlainText(source))
    .filter(({ match }) => !originalText.includes(match))
    .map(({ message }) => message);
  return [...new Set(messages)];
}
