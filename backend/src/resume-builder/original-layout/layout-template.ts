import { ResumeTemplate } from '../../resume-harness/schemas/resume-template.schema';
import {
  OriginalLayout,
  ORIGINAL_LAYOUT_KEY,
  Reproducibility,
} from './original-layout.types';

const NAME_FILLER = 'FULL NAME';
const CONTACT_FILLER = 'Email \\textbar\\ Phone \\textbar\\ Location \\textbar\\ LinkedIn';
const ENTRY_FILLER = '\\resentry{Role}{Organisation}{Dates}{Location}';
const ITEM_FILLER = "Achievement, in the candidate's own facts.";
const TEXT_FILLER = 'Two or three lines, written from CANDIDATE.md.';
const ENTRY_HEADING = /experience|work|employment|project|education|volunteer/i;

const SANS = [
  'arial', 'helvetica', 'calibri', 'carlito', 'liberation sans', 'segoe', 'verdana',
  'tahoma', 'open sans', 'roboto', 'lato', 'aptos', 'inter', 'sans',
];
const SERIF = ['times', 'georgia', 'cambria', 'garamond', 'book antiqua', 'palatino', 'serif'];

const BULLET_LABEL: Record<string, string> = {
  '•': '\\textbullet',
  '–': '\\textendash',
  '-': '-',
  '▪': '\\tiny$\\blacksquare$',
  '◦': '$\\circ$',
  '*': '$\\ast$',
  '➢': '$\\triangleright$',
  '►': '$\\triangleright$',
};

const TEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/** Round to one decimal and drop a trailing ".0", so 10.5 and 12 both read cleanly. */
const pt = (n: number): string => String(Math.round(n * 10) / 10);

const escapeTex = (text: string): string => text.replace(/[\\&%$#_{}~^]/g, (c) => TEX_ESCAPES[c]);

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Non-finite input (NaN, Infinity) takes the fallback; finite input is clamped to the range. */
const sane = (n: number, lo: number, hi: number, fallback: number): number =>
  clamp(Number.isFinite(n) ? n : fallback, lo, hi);

/** Headings come from an untrusted file: keep them to one short plain line. */
function cleanHeading(text: string): string {
  return text
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/[`"<>#]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:[*>+-]|\d+[.)])\s*)+/, '')
    .trim()
    .slice(0, 60)
    .trim();
}

function cleanHeadings(sections: string[]): string[] {
  return sections.map(cleanHeading).filter((s) => s.length > 0);
}

/** Named families map to the TeX package that sets them; anything else keeps Computer Modern. */
function fontSetup(family: string | undefined): { note: string; lines: string[] } {
  const name = (family ?? '').replace(/[^A-Za-z0-9 .-]/g, '').slice(0, 80).trim();
  const lower = name.toLowerCase();
  if (!lower) {
    return { note: 'Original family not detected; Computer Modern kept.', lines: [] };
  }
  const note = `Original family: ${name}.`;
  if (lower.includes('palatino') || lower.includes('book antiqua')) {
    return { note, lines: ['\\usepackage{mathpazo}'] };
  }
  if (SANS.some((s) => lower.includes(s))) {
    return {
      note,
      lines: ['\\usepackage[scaled=0.92]{helvet}', '\\renewcommand{\\familydefault}{\\sfdefault}'],
    };
  }
  if (SERIF.some((s) => lower.includes(s))) {
    return { note, lines: ['\\usepackage{mathptmx}'] };
  }
  return { note: `${note} Not mapped; Computer Modern kept.`, lines: [] };
}

export function reproducibility(layout: OriginalLayout): Reproducibility {
  if (layout.columns === 2) {
    return {
      ok: false,
      reason:
        "Your résumé is laid out in columns, which Keep my layout can't reproduce yet. Pick one of the templates instead.",
    };
  }
  if (layout.images > 0) {
    return {
      ok: false,
      reason:
        "Your résumé has pictures or icons, which Keep my layout can't reproduce yet. Pick one of the templates instead.",
    };
  }
  if (cleanHeadings(layout.sections).length < 2) {
    return {
      ok: false,
      reason:
        "We couldn't find your résumé's section headings, so Keep my layout isn't available for this file. Pick one of the templates instead.",
    };
  }
  return { ok: true };
}

export function layoutTemplate(layout: OriginalLayout): ResumeTemplate {
  const { marginsPt: rawMargins, bodyFont, nameFont, headingFont } = layout;
  const paperWidth = sane(layout.paper.widthPt, 144, 2000, 612);
  const paperHeight = sane(layout.paper.heightPt, 144, 2000, 792);
  const m = {
    top: sane(rawMargins.top, 9, Math.min(144, 0.35 * paperHeight), 54),
    bottom: sane(rawMargins.bottom, 9, Math.min(144, 0.35 * paperHeight), 54),
    left: sane(rawMargins.left, 9, Math.min(144, 0.35 * paperWidth), 54),
    right: sane(rawMargins.right, 9, Math.min(144, 0.35 * paperWidth), 54),
  };
  const body = sane(bodyFont.sizePt, 7, 16, 11);
  const headingSize = sane(headingFont.sizePt, 7, 24, body);
  const nameSize = sane(nameFont.sizePt, 8, 40, 18);
  const font = fontSetup(bodyFont.family);
  const bulletLabel = Object.prototype.hasOwnProperty.call(BULLET_LABEL, layout.bullet)
    ? BULLET_LABEL[layout.bullet]
    : '\\textbullet';
  const headingStyle = headingFont.bold ? '\\bfseries' : '';
  // titlesec passes the title to the last argument, so a section the review
  // adds is capitalised like the original's.
  const headingCase = headingFont.uppercase ? '\\MakeUppercase' : '';
  const nameStyle = nameFont.bold ? '\\bfseries' : '';
  const headings = cleanHeadings(layout.sections).slice(0, 15);

  const nameLine = String.raw`{\fontsize{${pt(nameSize)}}{${pt(nameSize * 1.2)}}\selectfont${nameStyle} ${NAME_FILLER}}`;
  const contactLine = String.raw`{\fontsize{${pt(body)}}{${pt(body * 1.2)}}\selectfont ${CONTACT_FILLER}}`;
  const header =
    layout.headerAlign === 'center'
      ? String.raw`\begin{center}
${nameLine}\\[0.35em]
${contactLine}
\end{center}`
      : String.raw`\noindent${nameLine}\\[0.35em]
\noindent${contactLine}`;

  const sections = headings
    .map((section) => {
      const content = ENTRY_HEADING.test(section)
        ? String.raw`${ENTRY_FILLER}
\begin{itemize}
  \item ${ITEM_FILLER}
\end{itemize}`
        : TEXT_FILLER;
      return String.raw`\ressection{${escapeTex(section)}}
${content}`;
    })
    .join('\n\n');

  const skeleton = String.raw`% Keep my layout: rebuilt from the candidate's own resume.
% ${font.note}
\documentclass{article}
\usepackage[paperwidth=${pt(paperWidth)}pt,paperheight=${pt(paperHeight)}pt,top=${pt(m.top)}pt,right=${pt(m.right)}pt,bottom=${pt(m.bottom)}pt,left=${pt(m.left)}pt]{geometry}
\usepackage{enumitem}
\usepackage{titlesec}
\usepackage[hidelinks]{hyperref}
\usepackage[T1]{fontenc}
${font.lines.join('\n')}${bulletLabel.includes('blacksquare') ? '\n\\usepackage{amssymb}' : ''}
\pagestyle{empty}

\AtBeginDocument{\fontsize{${pt(body)}}{${pt(body * 1.2)}}\selectfont}
\renewcommand{\normalsize}{\fontsize{${pt(body)}}{${pt(body * 1.2)}}\selectfont}

% Section headings, as the original sets them.
\titleformat{\section}{\normalfont\fontsize{${pt(headingSize)}}{${pt(headingSize * 1.2)}}\selectfont${headingStyle}}{}{0pt}{${headingCase}}
\titlespacing*{\section}{0pt}{0.8em}{0.3em}
\newcommand{\ressection}[1]{\section*{#1}}

\setlist[itemize]{label={${bulletLabel}},leftmargin=1.2em,itemsep=0.1em,topsep=0.2em,parsep=0pt}

% One entry: #1 role  #2 organisation  #3 dates  #4 location
\newcommand{\resentry}[4]{%
  \noindent\textbf{#1}\hfill#3\\
  \textit{#2}\hfill#4\par\vspace{0.2em}}

\begin{document}

${header}

${sections}

\end{document}
`;

  const constraints = [
    `Keep these sections, in this order, with these exact headings: ${headings
      .map((s) => `"${s}"`)
      .join(', ')}.`,
    "Add a section only where the review asks for one, or where the candidate's facts have content that fits none of these sections (for example a summary). Never drop a fact to fit the layout. Give an added section the same heading style and place it where it fits.",
    'Keep the page size, margins, fonts, font sizes, heading style and bullet style defined in the TEMPLATE.tex preamble. Change content only.',
    'Do not add colour, rules, icons or columns the original does not have.',
    'Replace every placeholder line with the candidate\'s own facts. Do not leave any placeholder text in the finished résumé.',
  ];

  return {
    key: ORIGINAL_LAYOUT_KEY,
    name: 'Keep my layout',
    description:
      "Your own résumé's page size, margins, fonts, section order and headings, and bullet style.",
    rank: 0,
    previewSvg: '',
    skeleton,
    constraints,
    placeholders: [
      NAME_FILLER,
      CONTACT_FILLER,
      ENTRY_FILLER,
      ITEM_FILLER,
      TEXT_FILLER,
    ],
    knobs: [],
    isActive: true,
  } as ResumeTemplate;
}
