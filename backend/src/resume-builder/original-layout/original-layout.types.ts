/**
 * JOB-170: "Keep my layout". The candidate's own résumé layout, read
 * deterministically from the uploaded PDF or DOCX, then rebuilt as a LaTeX
 * template the harness writes the corrected résumé into.
 */

/** Template key a session uses when it writes into the candidate's own layout. */
export const ORIGINAL_LAYOUT_KEY = 'original-layout';

/** Words that name a résumé section; a bold line needs one to count as a heading. */
export const SECTION_WORD =
  /\b(summary|profile|objective|about|experience|employment|work|history|career|education|academic|skills|competencies|expertise|technologies|tools|projects|certifications?|certificates|licen[cs]es|awards|honou?rs|achievements|accomplishments|highlights|publications|research|languages|interests|hobbies|volunteer(ing)?|leadership|activities|training|courses|coursework|references|qualifications|affiliations|memberships|patents|portfolio)\b/i;

export interface OriginalLayout {
  source: 'pdf' | 'docx';
  pageCount: number;
  /** Page size in PostScript points (1/72 in). Letter is 612 x 792. */
  paper: { widthPt: number; heightPt: number };
  marginsPt: { top: number; right: number; bottom: number; left: number };
  /** Family as the document names it (e.g. "Calibri", "Times New Roman"), when known. */
  bodyFont: { family?: string; sizePt: number };
  nameFont: { sizePt: number; bold: boolean };
  headingFont: { sizePt: number; bold: boolean; uppercase: boolean };
  /** Alignment of the name and contact block at the top of page one. */
  headerAlign: 'left' | 'center';
  /** Section headings exactly as written in the original, in document order. */
  sections: string[];
  /** Glyph that starts list items, e.g. "•", "–", "▪". Empty when none was found. */
  bullet: string;
  /** 2 when body text runs in side-by-side columns or a sidebar. */
  columns: 1 | 2;
  /** Pictures, icons or logos embedded in the document. */
  images: number;
}

export type Reproducibility = { ok: true } | { ok: false; reason: string };
