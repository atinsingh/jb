import { consistentHeadings } from './headings';

// JOB-170: real résumés put bold company lines and repeated sub-headings next to
// their section headings. Only the section headings should become sections.
describe('consistentHeadings', () => {
  const h = (text: string, sizePt = 11) => ({ text, sizePt });

  it('drops bold company and location lines in a caps-headed résumé', () => {
    const kept = consistentHeadings([
      h('ENGINEERING SUMMARY'),
      h('TECHNOLOGY'),
      h('PROFESSIONAL EXPERIENCE'),
      h('Atlanta, GA'),
      h('Key Projects'),
      h('NEC Corporation 2011 – 2014', 10.5),
      h('EDUCATION'),
      h('AWARDS & RECOGNITION'),
    ]);
    expect(kept.map((c) => c.text)).toEqual([
      'ENGINEERING SUMMARY', 'TECHNOLOGY', 'PROFESSIONAL EXPERIENCE', 'Key Projects', 'EDUCATION', 'AWARDS & RECOGNITION',
    ]);
  });

  it('drops a sub-heading repeated under each role and lines set at another size', () => {
    const kept = consistentHeadings([
      h('(Solution Architect/Java Developer)', 12),
      h('Professional Summary', 14),
      h('TECHNICAL SKILLS', 14),
      h('Key Achievements:', 11),
      h('WORK EXPERIENCE', 14),
      h('Key Achievements:', 11),
    ]);
    // A mixed-case section among caps headings is still a section.
    expect(kept.map((c) => c.text)).toEqual(['Professional Summary', 'TECHNICAL SKILLS', 'WORK EXPERIENCE']);
  });

  it('keeps custom mixed-case headings that share the section style', () => {
    const kept = consistentHeadings([h('Summary', 12), h('Experience', 12), h('Other Initiatives', 12)]);
    expect(kept.map((c) => c.text)).toEqual(['Summary', 'Experience', 'Other Initiatives']);
  });
});
