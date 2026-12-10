import { findContentProblems, findFiller } from '../latex/content-guard';

/**
 * A compiled document is not a finished résumé.
 *
 * This exists because of a real report: the build reported "passing" on two
 * consecutive revisions and the PDF contained the single line
 * `< newlycreatedresumecontent >`. `latexmk` cannot tell a career from a
 * placeholder — both typeset perfectly — so something else has to.
 */

const REAL = String.raw`\documentclass{article}
\usepackage{geometry}
\begin{document}
{\Huge Jordan Reyes}
Senior Backend Engineer \textbar\ jordan@example.com
\section*{Experience}
\textbf{Staff Engineer} Stripe 2019--2024
\begin{itemize}
  \item Cut payment retry latency by 40 percent across the EU corridor.
\end{itemize}
\end{document}`;

const SKELETON = String.raw`\documentclass{article}
\begin{document}
{\Huge FULL NAME}
\ressection{Summary}
Two or three lines, written from CANDIDATE.md.
\ressection{Experience}
\resentry{Role}{Organisation}{Dates}{Location}
\end{document}`;

const PLACEHOLDERS = [
  'FULL NAME',
  'Two or three lines, written from CANDIDATE.md.',
  '\\resentry{Role}{Organisation}{Dates}{Location}',
];

describe('findContentProblems', () => {
  it('rejects a link label that invents a different contact address', () => {
    const latex = REAL.replace('jordan@example.com', String.raw`\href{https://example.test/jordan-reyes}{linkedin.com/in/jordan-reyes}`);
    expect(findContentProblems({ latex }).join(' ')).toMatch(/link label.*destination/i);
    expect(findContentProblems({ latex: latex.replace('linkedin.com/in/jordan-reyes', 'example.test/jordan-reyes') })).toEqual([]);
    expect(findContentProblems({ latex: latex.replace('linkedin.com/in/jordan-reyes', 'Profile') })).toEqual([]);
  });
  it('passes a résumé that carries the candidate’s own facts', () => {
    expect(
      findContentProblems({
        latex: REAL,
        placeholders: PLACEHOLDERS,
        candidateName: 'Jordan Reyes',
      }),
    ).toEqual([]);
  });

  it('catches the reported failure: a document that is only a placeholder token', () => {
    const problems = findContentProblems({
      latex: String.raw`\documentclass{article}
\begin{document}
< newlycreatedresumecontent >
\end{document}`,
      placeholders: PLACEHOLDERS,
      candidateName: 'Jordan Reyes',
    });

    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).toMatch(/newlycreatedresumecontent/);
  });

  it('catches a compiled template — the skeleton’s own filler left in place', () => {
    const problems = findContentProblems({
      latex: SKELETON,
      placeholders: PLACEHOLDERS,
      candidateName: 'Jordan Reyes',
    });

    // Every unreplaced filler string is named, so the repair prompt can be
    // specific rather than "try again".
    expect(problems.join(' ')).toContain('FULL NAME');
    expect(problems.join(' ')).toContain('Two or three lines');
    expect(problems.join(' ')).toContain('resentry{Role}');
  });

  it('keeps the scaffolding the template wants kept', () => {
    // \ressection{Summary} is structure, not filler, and is not in the
    // placeholder list — so a document using it is not accused of being unfilled.
    const problems = findContentProblems({
      latex: REAL.replace('\\section*{Experience}', '\\ressection{Experience}'),
      placeholders: PLACEHOLDERS,
      candidateName: 'Jordan Reyes',
    });
    expect(problems).toEqual([]);
  });

  it('notices when the candidate’s own name is missing', () => {
    const problems = findContentProblems({
      latex: REAL.replace('Jordan Reyes', 'A. Candidate'),
      placeholders: PLACEHOLDERS,
      candidateName: 'Jordan Reyes',
    });
    expect(problems.join(' ')).toMatch(/Jordan Reyes/);
  });

  it('catches generic filler a template list could never enumerate', () => {
    for (const filler of [
      '[Your Name Here]',
      'Lorem ipsum dolor sit amet, consectetur.',
      'TODO: add the work history',
      '[insert achievements]',
    ]) {
      const problems = findContentProblems({
        latex: REAL.replace(
          'Cut payment retry latency by 40 percent across the EU corridor.',
          filler,
        ),
        placeholders: PLACEHOLDERS,
        candidateName: 'Jordan Reyes',
      });
      expect(problems.length).toBeGreaterThan(0);
    }
  });

  it('does not mistake ordinary LaTeX for a placeholder', () => {
    // Angle brackets appear legitimately in maths and in URLs; the guard must
    // not fire on a document that merely uses them.
    const problems = findContentProblems({
      latex: REAL.replace(
        'Cut payment retry latency by 40 percent across the EU corridor.',
        'Reduced p99 latency to \\textless 40ms across the EU corridor.',
      ),
      placeholders: PLACEHOLDERS,
      candidateName: 'Jordan Reyes',
    });
    expect(problems).toEqual([]);
  });

  it('flags a document with essentially no prose at all', () => {
    const problems = findContentProblems({
      latex: String.raw`\documentclass{article}
\begin{document}
\end{document}`,
      placeholders: [],
      candidateName: undefined,
    });
    expect(problems.length).toBeGreaterThan(0);
  });

  it('works with nothing to compare against', () => {
    // No template and no known name: the generic checks still apply, and a
    // genuine résumé still passes.
    expect(findContentProblems({ latex: REAL })).toEqual([]);
  });

  it('rejects duplicate document boundaries even when latexmk accepts them', () => {
    const problems = findContentProblems({
      latex: `${REAL}\n\\end{document}`,
      candidateName: 'Jordan Reyes',
    });
    expect(problems.join(' ')).toMatch(/exactly one.*end\{document\}/i);
  });

  it('rejects empty sections that render as ruled whitespace', () => {
    const problems = findContentProblems({
      latex: REAL.replace(
        '\\section*{Experience}\n\\textbf{Staff Engineer}',
        '\\section*{Experience}\n\\section*{Skills}\n\\textbf{Staff Engineer}',
      ),
      candidateName: 'Jordan Reyes',
    });
    expect(problems.join(' ')).toMatch(/empty section.*Experience/i);
  });

  it('rejects a career summary when the candidate has only identity and eligibility facts', () => {
    const sparse = String.raw`\documentclass{article}
\begin{document}
John Doe
\section*{Summary}
IT professional focused on software engineering and technical solutions.
\section*{Eligibility}
Sponsorship not required. Relocation not open.
\end{document}`;
    const candidateMarkdown = `# Candidate facts

## Identity

- Name: John Doe
- Email: john.doe@example.com

## Eligibility

- Sponsorship: not required
- Relocation: not open
`;
    const problems = findContentProblems({
      latex: sparse,
      candidateName: 'John Doe',
      candidateMarkdown,
    });
    expect(problems.join(' ')).toMatch(/Summary.*no career evidence/i);
  });

  it('rejects a contact-only document when the profile has no career facts to add', () => {
    const contactOnly = String.raw`\documentclass{article}
\begin{document}
John Doe\\
john.doe@example.com\\
Toronto
\end{document}`;
    const candidateMarkdown = `# Candidate facts

## Identity

- Name: John Doe
- Email: john.doe@example.com
- Location: Toronto
`;
    const problems = findContentProblems({
      latex: contactOnly,
      candidateName: 'John Doe',
      candidateMarkdown,
    });

    expect(problems.join(' ')).toMatch(/no career facts/i);
  });

  it('rejects a work or school location copied from the candidate contact details', () => {
    const candidateMarkdown = `# Candidate facts\n\n## Identity\n- Name: Jordan Reyes\n- Location: Example City\n\n## Experience\n### Backend Engineer, Example Payments (2022-2025)\n- Built a payment service.\n\n## Education\n- BSc Computer Science, Example University, 2021.\n`;
    const latex = String.raw`\documentclass{article}
\begin{document}
Jordan Reyes
\ressection{Experience}
\resentry{Backend Engineer}{Example Payments}{2022--2025}{Example City}
Built a payment service.
\ressection{Education}
\resentry{BSc Computer Science}{Example University}{2021}{Example City}
\end{document}`;

    const problems = findContentProblems({ latex, candidateName: 'Jordan Reyes', candidateMarkdown });

    expect(problems.join(' ')).toMatch(/Experience entry location.*Example City.*no source/i);
    expect(problems.join(' ')).toMatch(/Education entry location.*Example City.*no source/i);
    expect(findContentProblems({
      latex,
      candidateName: 'Jordan Reyes',
      candidateMarkdown: candidateMarkdown.replace(
        '## Education',
        '- Location: Example City\n\n## Education\n- Location: Example City',
      ),
    })).toEqual([]);
    expect(findContentProblems({
      latex,
      candidateName: 'Jordan Reyes',
      candidateMarkdown,
      userFacts: 'I worked at Example Payments in Example City and studied at Example University in Example City.',
    })).toEqual([]);
    expect(findContentProblems({
      latex,
      candidateName: 'Jordan Reyes',
      candidateMarkdown,
      userFacts: 'The jobs and the school were in Example City.',
    })).toEqual([]);
  });

  it('accepts a chat-sourced résumé for someone else, including sections Settings does not have', () => {
    const identityOnly = `# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n- Location: Toronto\n`;
    const chat = [
      'Write a resume for Jane Doe.',
      'Experience: engineer at Acme in Ottawa.',
      'Education: BSc from Example University.',
      'Skills: TypeScript.',
      'Certifications: AWS certificate.',
      'Achievements: awarded for shipping payments.',
      'Summary: backend engineer who ships payments.',
    ].join(' ');
    const latex = String.raw`\documentclass{article}
\begin{document}
Jane Doe
\ressection{Summary}
Backend engineer who ships payments at Acme.
\ressection{Experience}
\resentry{Engineer}{Acme}{2020--2024}{Ottawa}
Built checkout payments for the storefront.
\ressection{Education}
\resentry{BSc}{Example University}{2019}{Ottawa}
\ressection{Skills}
TypeScript
\ressection{Certifications}
AWS certificate
\ressection{Achievements}
Awarded for shipping payments.
\end{document}`;

    expect(findContentProblems({
      latex,
      candidateName: 'Jordan Reyes',
      candidateMarkdown: identityOnly,
      userFacts: chat,
    })).toEqual([]);
    expect(findContentProblems({
      latex: latex.replace(/Jane Doe/g, 'Jordan Reyes'),
      candidateName: 'Jordan Reyes',
      candidateMarkdown: identityOnly,
      userFacts: chat,
    }).join(' ')).toMatch(/Jane Doe/);
  });

  it('requires the latest cued name and accepts a later employer or skill', () => {
    const identityOnly = `# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n`;
    const chat = [
      'Write a resume for Jane Doe. Experience: engineer at Acme. Skills: TypeScript.',
      'Change the name to Alicia Chen and the employer to Globex. Skills: Go.',
    ].join('\n');
    const corrected = String.raw`\documentclass{article}
\begin{document}
Alicia Chen
\section*{Experience}
Engineer at Globex, 2020 to 2024. Shipped payments for the storefront team.
\section*{Skills}
Go
\end{document}`;
    const stale = corrected.replace('Alicia Chen', 'Jane Doe').replace('Globex', 'Acme');

    expect(findContentProblems({
      latex: corrected,
      candidateName: 'Jordan Reyes',
      candidateMarkdown: identityOnly,
      userFacts: chat,
    })).toEqual([]);
    expect(findContentProblems({
      latex: stale,
      candidateName: 'Jordan Reyes',
      candidateMarkdown: identityOnly,
      userFacts: chat,
    }).join(' ')).toMatch(/Alicia Chen/);
  });

  it('still rejects sections that neither Settings nor the chat support', () => {
    const identityOnly = `# Candidate facts\n\n## Identity\n\n- Name: Jordan Reyes\n`;
    const latex = String.raw`\documentclass{article}
\begin{document}
Jane Doe
\section*{Experience}
Engineer at a company the chat never named, 2020 to 2024.
\end{document}`;

    const problems = findContentProblems({
      latex,
      candidateName: 'Jordan Reyes',
      candidateMarkdown: identityOnly,
      userFacts: 'Write a resume for Jane Doe.',
    });

    expect(problems.join(' ')).toMatch(/no Experience facts/i);
    expect(problems.join(' ')).toMatch(/no career facts/i);
  });
});

describe('findFiller', () => {
  it('reports every hit of a pattern, so a candidate phrase cannot hide invented filler', () => {
    expect(findFiller('TODO list app\nTODO: add metrics').map(({ match }) => match)).toEqual([
      'TODO list app',
      'TODO: add metrics',
    ]);
  });

  it('keeps one LaTeX message per pattern', () => {
    const problems = findContentProblems({
      latex: String.raw`\documentclass{article}
\begin{document}
TODO: add metrics
TODO: add the work history
\end{document}`,
      candidateName: 'Jordan Reyes',
    });
    expect(problems.filter((problem) => /unfinished note/.test(problem))).toHaveLength(1);
  });
});
