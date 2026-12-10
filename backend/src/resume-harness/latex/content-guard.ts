/**
 * Tells a finished résumé from a compiled template.
 *
 * `latexmk` exiting 0 says the document typesets. It says nothing about
 * whether the document is about anybody. Filler typesets exactly as cleanly as
 * a career, which is how a session can report "revision 1 · build passing",
 * then "revision 2 · build passing", and hand back a PDF whose entire content
 * is `< newlycreatedresumecontent >`. That happened, and it is what this file
 * exists to stop.
 *
 * The checks are deliberately cheap and deterministic — no model is asked
 * whether the résumé is good, only whether it still looks like scaffolding.
 * Being wrong here is expensive in both directions: a false positive burns a
 * repair turn on a good document, a false negative ships a blank one.
 */

export interface ContentGuardInput {
  /** The LaTeX the harness produced. */
  latex: string;
  /**
   * Filler strings declared by the active template. A finished résumé must
   * contain none of them; the template's scaffolding is deliberately absent
   * from this list.
   */
  placeholders?: string[];
  /** The candidate's name, when the profile has one. */
  candidateName?: string;
  /** Exact factual source written to the sandbox for this session. */
  candidateMarkdown?: string;
  /** Candidate-supplied facts from the current and earlier instructions. */
  userFacts?: string;
}

const SECTION_SUPPORT: Record<string, RegExp> = {
  Experience: /\b(experience|worked|working|engineer|employer|employed)\b/i,
  Education: /\b(education|studied|studying|degree|university|college|school|bachelor|master|phd|bsc|msc)\b/i,
  Skills: /\bskills?\b/i,
  Certifications: /\b(certifications?|certified|certificates?)\b/i,
  Achievements: /\b(achievements?|awarded|awards?)\b/i,
  Summary: /\bsummary\b/i,
};

/** Whether chat text states a career category the guard can accept. */
export function chatHasCareerEvidence(userFacts?: string): boolean {
  if (!userFacts) return false;
  return Object.values(SECTION_SUPPORT).some((pattern) => pattern.test(userFacts));
}

/**
 * The last person the user named. Cues stay narrow so ordinary edits are not
 * read as a new identity.
 */
export function latestCuedName(userFacts?: string): string | undefined {
  if (!userFacts) return undefined;
  const cues = /\b(?:(?:resume|résumé|cv)\s+for|change\s+the\s+name\s+to|(?:his|her|their)\s+name\s+is|name\s+is|named)\s+/gi;
  let last: string | undefined;
  for (const match of userFacts.matchAll(cues)) {
    const rest = userFacts.slice((match.index ?? 0) + match[0].length);
    const name = /^([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})/.exec(rest);
    if (name) last = name[1];
  }
  return last;
}

function chatSupportsSection(userFacts: string, sourceHeading: string): boolean {
  return SECTION_SUPPORT[sourceHeading]?.test(userFacts) ?? false;
}

/** Whether the factual source contains at least one career-content category. */
export function hasCareerEvidence(candidateMarkdown?: string): boolean | undefined {
  return candidateMarkdown
    ? /^(?:##\s+(?:Experience|Education|Skills|Certifications|Achievements)\s*|-\s*Headline\s*:|Summary\s*:)/im.test(
        candidateMarkdown,
      )
    : undefined;
}

/**
 * Filler no template list could enumerate, because it comes from the model
 * rather than from the skeleton.
 *
 * Each pattern is anchored to something a real résumé would not say. Angle
 * brackets are the interesting case: `<...>` is not LaTeX a résumé writes by
 * hand, and it is exactly the shape a model emits when it means "your content
 * goes here" — but `\textless` and maths mode use them legitimately, so the
 * pattern requires a bare `<` that is not part of a control sequence.
 */
const GENERIC_FILLER: { pattern: RegExp; describe: (m: string) => string }[] = [
  {
    pattern:
      /(?<!\\text)(?<![a-zA-Z\\])<\s*[A-Za-z][A-Za-z0-9 _./-]{2,60}\s*>/g,
    describe: (m) => `a placeholder token ${m.trim()} is still in the document`,
  },
  {
    pattern:
      /\[(?:your|insert|add|candidate|name|company|role)[^\]\n]{0,60}\]/gi,
    describe: (m) =>
      `a bracketed placeholder ${m.trim()} is still in the document`,
  },
  {
    pattern: /\bTODO\b[^\n]{0,60}/g,
    describe: (m) =>
      `an unfinished note "${m.trim()}" is still in the document`,
  },
  {
    pattern: /\bLorem ipsum\b[^\n]{0,60}/gi,
    describe: () => 'the document contains Lorem ipsum filler text',
  },
];

/** Every hit of each generic filler pattern in `text`, with the reason it is filler. */
export function findFiller(text: string): { match: string; message: string; pattern: number }[] {
  const found: { match: string; message: string; pattern: number }[] = [];
  GENERIC_FILLER.forEach(({ pattern, describe }, index) => {
    for (const hit of text.matchAll(pattern)) {
      found.push({ match: hit[0], message: describe(hit[0]), pattern: index });
    }
  });
  return found;
}

/** Body text between \begin{document} and \end{document}, commands stripped. */
function prose(latex: string): string {
  const body = /\\begin\{document\}([\s\S]*?)\\end\{document\}/.exec(latex);
  return (
    (body ? body[1] : latex)
      // Drop comments, commands and their braces so what remains is words.
      .replace(/(^|[^\\])%.*$/gm, '$1')
      .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Everything wrong with this document, in words a harness can act on.
 *
 * Empty means the document looks like somebody's résumé. Each entry is phrased
 * as a instruction-ready statement, because it is fed straight back into a
 * repair turn.
 */
export function findContentProblems(input: ContentGuardInput): string[] {
  const { latex, placeholders = [], candidateName, candidateMarkdown, userFacts = '' } = input;
  const problems: string[] = [];

  const beginCount = latex.match(/\\begin\{document\}/g)?.length || 0;
  const endCount = latex.match(/\\end\{document\}/g)?.length || 0;
  if (beginCount !== 1) {
    problems.push(
      `the file must contain exactly one \\begin{document}; found ${beginCount}`,
    );
  }
  if (endCount !== 1) {
    problems.push(
      `the file must contain exactly one \\end{document}; found ${endCount}`,
    );
  }

  // 1. The template's own filler, still in place. This is the precise check:
  //    the template author said these strings are scaffolding to replace.
  for (const filler of placeholders) {
    if (filler && latex.includes(filler)) {
      problems.push(
        `the template's placeholder text "${filler}" was never replaced`,
      );
    }
  }

  // 2. Filler the model invented. A template list cannot anticipate this.
  //    One message per pattern, however many times it appears.
  const reported = new Set<number>();
  for (const hit of findFiller(latex)) {
    if (reported.has(hit.pattern)) continue;
    reported.add(hit.pattern);
    problems.push(hit.message);
  }

  const words = prose(latex);
  // A descriptive label is fine; a displayed web address must identify the
  // same site as the actual destination. Models sometimes invent LinkedIn
  // labels even when the supplied profile is hosted elsewhere.
  for (const link of latex.matchAll(/\\href\{(https?:\/\/[^{}]+)\}\{([^{}]+)\}/g)) {
    const label = link[2].trim();
    if (!/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:]|$)/i.test(label)) continue;
    try {
      const displayed = new URL(/^https?:\/\//i.test(label) ? label : `https://${label}`);
      const destination = new URL(link[1]);
      if (displayed.hostname.replace(/^www\./, '') !== destination.hostname.replace(/^www\./, '')) {
        problems.push(`the link label "${label}" does not match its destination; display the supplied address or a descriptive label`);
      }
    } catch { /* Other syntax is checked by the LaTeX compiler. */ }
  }
  const profileCareer = hasCareerEvidence(candidateMarkdown);
  const chatCareer = chatHasCareerEvidence(userFacts);
  const candidateHasCareerEvidence = profileCareer === true || chatCareer ? true : profileCareer;

  // Identity alone can typeset into a technically valid PDF, but it is not a
  // usable resume. Do not publish a page that contains only a name and contact
  // details when neither the profile nor the chat has career evidence.
  if (candidateHasCareerEvidence === false) {
    problems.push(
      'Your profile has no career facts; import a resume or add experience, education, skills, certifications, or achievements before publishing a PDF',
    );
  }

  // 3. A compiler accepts duplicate document endings and empty section
  // scaffolding, but both render as a broken candidate document.
  const sections = [
    ...latex.matchAll(/\\(?:ressection|section\*?)\{([^}]+)\}/g),
  ];
  for (let index = 0; index < sections.length; index++) {
    const section = sections[index];
    const bodyStart = (section.index || 0) + section[0].length;
    const closing = latex.indexOf('\\end{document}', bodyStart);
    const bodyEnd =
      index + 1 < sections.length
        ? sections[index + 1].index || latex.length
        : closing === -1
          ? latex.length
          : closing;
    if (plainText(latex.slice(bodyStart, bodyEnd)).length === 0) {
      problems.push(`the empty section "${section[1]}" must be removed`);
    }
  }

  // 4. The candidate file can prove that whole biographical categories are
  // absent. Enforce that cheap fact deterministically instead of asking the
  // same model that wrote the document to grade itself.
  if (candidateMarkdown) {
    const candidateSections = new Set(
      [...candidateMarkdown.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) =>
        normalizeHeading(m[1]),
      ),
    );
    const guardedSections: Record<string, string> = {
      experience: 'Experience',
      education: 'Education',
      skills: 'Skills',
      certifications: 'Certifications',
      certification: 'Certifications',
      achievements: 'Achievements',
      achievement: 'Achievements',
    };
    for (const section of sections) {
      const normalized = normalizeHeading(section[1]);
      const sourceHeading = guardedSections[normalized];
      if (
        sourceHeading &&
        !candidateSections.has(normalizeHeading(sourceHeading)) &&
        !chatSupportsSection(userFacts, sourceHeading)
      ) {
        problems.push(
          `the resume has a ${section[1]} section but your profile has no ${sourceHeading} facts`,
        );
      }
    }

    const hasSummary = sections.some((section) =>
      /^(?:summary|profile|objective)$/.test(normalizeHeading(section[1])),
    );
    if (hasSummary && !candidateHasCareerEvidence && !chatSupportsSection(userFacts, 'Summary')) {
      problems.push(
        'the resume has a Summary section but your profile contains no career evidence to summarize',
      );
    }

    // The classic template's fourth entry argument is a workplace or school
    // location. A candidate's contact city cannot substantiate either one.
    // Compare it with the matching source category before publishing a PDF.
    for (const entry of latex.matchAll(/\\resentry\{([^{}]*)\}\{([^{}]*)\}\{([^{}]*)\}\{([^{}]*)\}/g)) {
      const location = entry[4].trim();
      if (!location) continue;
      const before = latex.slice(0, entry.index);
      const heading = [...before.matchAll(/\\(?:ressection|section\*?)\{([^}]+)\}/g)]
        .at(-1)?.[1]?.trim();
      if (!heading || !/^(Experience|Education)$/i.test(heading)) continue;
      const sourceStart = new RegExp(`^##\\s+${escapeRegExp(heading)}\\s*$`, 'im').exec(candidateMarkdown);
      const source = sourceStart
        ? candidateMarkdown.slice(
            sourceStart.index + sourceStart[0].length,
            candidateMarkdown.indexOf('\n## ', sourceStart.index + sourceStart[0].length) === -1
              ? undefined
              : candidateMarkdown.indexOf('\n## ', sourceStart.index + sourceStart[0].length),
          )
        : '';
      // shortcut: negated employers, dates, and cities are not parsed; latest-wins is in SESSION_FACTS.md, upgrade when a contradicted city must fail the guard
      const instructionSupportsEntry = userFacts.toLowerCase().includes(location.toLowerCase());
      if (!source.toLowerCase().includes(location.toLowerCase()) && !instructionSupportsEntry) {
        problems.push(`${heading} entry location "${location}" has no source in your profile; remove the location`);
      }
    }
  }

  // 5. A résumé that never says the person's name is not their résumé.
  //    A name stated in chat replaces the account name. The latest cue wins.
  const cuedName = latestCuedName(userFacts);
  const requiredName = cuedName || candidateName;
  if (requiredName) {
    const surname = requiredName.trim().split(/\s+/).pop() || requiredName;
    const hasName =
      latex.includes(requiredName) ||
      (surname.length > 2 &&
        new RegExp(`\\b${escapeRegExp(surname)}\\b`, 'i').test(latex));
    if (!hasName) {
      problems.push(
        cuedName
          ? `the current instruction names "${cuedName}" but the document does not`
          : `the document never names the candidate — "${candidateName}" does not appear in it`,
      );
    }
  }

  // 6. Nothing was written at all. A document with a preamble and no body
  //    compiles to a blank page, which is the most literal version of this bug.
  if (words.length < 40 && candidateHasCareerEvidence !== false) {
    problems.push(
      `the document has almost no content — ${words.length} characters of text outside its LaTeX commands`,
    );
  }

  return problems;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function plainText(value: string): string {
  return value
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeHeading(value: string): string {
  return value.toLowerCase().replace(/[^a-z]+/g, '');
}
