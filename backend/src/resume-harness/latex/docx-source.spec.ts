import { correctionInstruction } from '../../resume-builder/compare-correction';
import { docxContentProblems, docxPlainText, droppedLines, sameDocxWords } from './docx-source';

const SOURCE = [
  '# Word résumé text. Edit only what the instruction asks for.',
  'p1 (heading): [[1]]Jordan Reyes',
  'p7 (bullet): [[1]]Acme Corp[[tab]][[2]]2020 – 2024',
  'p8 (bullet): [[obj1:Photo]] Led payments[[br]]across the EU',
  'new like p7: Built the ledger[[tab]]2021',
].join('\n');

describe('docxPlainText', () => {
  it('keeps one clean line per paragraph and drops comments, prefixes and markers', () => {
    expect(docxPlainText(SOURCE)).toBe(
      [
        'Jordan Reyes',
        'Acme Corp 2020 – 2024',
        'Photo Led payments across the EU',
        'Built the ledger 2021',
      ].join('\n'),
    );
  });
});

describe('droppedLines', () => {
  const before = Array.from(
    { length: 10 },
    (_, i) => `p${i + 1} (bullet): [[1]]Line ${i + 1}`,
  ).join('\n');
  const keeping = (count: number) => before.split('\n').slice(0, count).join('\n');

  it('ignores a few missing lines, which is ordinary editing', () => {
    expect(droppedLines(before, keeping(8), 'Tighten the summary')).toEqual([]);
  });

  it('reports the lines as they were, so they can be put back with their formatting', () => {
    expect(droppedLines(before, keeping(5), 'Tighten the summary')).toEqual([
      'p6 (bullet): [[1]]Line 6',
      'p7 (bullet): [[1]]Line 7',
      'p8 (bullet): [[1]]Line 8',
      'p9 (bullet): [[1]]Line 9',
      'p10 (bullet): [[1]]Line 10',
    ]);
  });

  it('allows large losses when the instruction asks for a removal', () => {
    expect(droppedLines(before, keeping(5), 'Remove the 2019 role')).toEqual([]);
  });

  it('reports a single lost line in a Compare correction, which forbids removals but may quote a fix that says cut', () => {
    const instruction = correctionInstruction([{ message: 'Wordy', fix: 'Cut the buzzwords.' }], true);
    expect(droppedLines(before, keeping(9), instruction)).toEqual(['p10 (bullet): [[1]]Line 10']);
  });

  it('reports a removal that takes more than half of the numbered lines', () => {
    expect(droppedLines(before, keeping(4), 'Remove the 2019 role')).toHaveLength(6);
  });

  it('lets a removal scoped to pages or everything take more than half', () => {
    expect(droppedLines(before, keeping(4), 'Remove everything after page one')).toEqual([]);
  });

  it('counts lost new like lines against the half-document limit', () => {
    const added = Array.from({ length: 10 }, (_, i) => `new like p${i + 1}: Added ${i + 1}`);
    const original = [before, ...added].join('\n');
    expect(droppedLines(original, keeping(5), 'Shorten the summary')).toHaveLength(15);
  });

  it('counts an added line as missing when nothing replaces its text', () => {
    const added = `${before}\nnew like p7: Built the ledger`;
    expect(droppedLines(added, before, 'Do not remove anything.')).toEqual([
      'new like p7: Built the ledger',
    ]);
  });
});

describe('docxContentProblems', () => {
  it('flags filler the model invented', () => {
    const problems = docxContentProblems(
      'p1 (heading): < newlycreatedresumecontent >',
      SOURCE,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/placeholder token/);
  });

  it('does not flag wording the candidate already wrote', () => {
    const original = 'p1 (bullet): TODO list is a Kanban board';
    expect(docxContentProblems(original, original)).toEqual([]);
  });

  it('flags invented filler even when the candidate already wrote a similar phrase', () => {
    const original = 'p1 (bullet): TODO list app';
    const source = 'p1 (bullet): TODO list app\np2 (bullet): TODO: add metrics';
    const problems = docxContentProblems(source, original);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/TODO: add metrics/);
  });
});

describe('sameDocxWords', () => {
  it('treats a changed kind hint and trailing spaces as no change to the words', () => {
    expect(
      sameDocxWords('p2 (table cell): [[1]]Senior Engineer', 'p2 (bullet): [[1]]Senior Engineer  '),
    ).toBe(true);
    expect(sameDocxWords('p2 (line): [[1]]Senior Engineer', 'p2 (line): [[1]]Staff Engineer')).toBe(false);
  });
});

describe('docxPlainText with an added line that carries a kind hint', () => {
  it('reads the text after the hint', () => {
    expect(docxPlainText('new like p7 (bullet): Built the ledger')).toBe('Built the ledger');
  });
});
