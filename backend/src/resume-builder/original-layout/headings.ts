import { SECTION_WORD } from './original-layout.types';

export interface HeadingCandidate {
  text: string;
  sizePt: number;
}

const key = (text: string): string => text.toLowerCase().replace(/[:\s]+$/, '').trim();
const isCaps = (text: string): boolean => {
  const letters = text.replace(/[^A-Za-z]/g, '');
  return letters.length >= 3 && letters === letters.toUpperCase();
};

/**
 * Keeps the lines that look like the résumé's real section headings.
 *
 * Headings that name a section ("Experience", "EDUCATION") set the style: the
 * size and capitalisation most of them share. Other candidates must match it,
 * which drops bold company or location lines. A heading repeated in the
 * document is a sub-heading inside entries ("Key Achievements:"), not a section.
 */
export function consistentHeadings<T extends HeadingCandidate>(candidates: T[]): T[] {
  const counts = new Map<string, number>();
  for (const c of candidates) counts.set(key(c.text), (counts.get(key(c.text)) ?? 0) + 1);
  const unique = candidates.filter((c) => counts.get(key(c.text)) === 1);

  const named = unique.filter((c) => SECTION_WORD.test(c.text));
  if (named.length < 2) return unique;

  const bySize = new Map<number, number>();
  for (const c of named) {
    const size = Math.round(c.sizePt * 2) / 2;
    bySize.set(size, (bySize.get(size) ?? 0) + 1);
  }
  const size = [...bySize.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const caps = named.filter((c) => isCaps(c.text)).length * 3 >= named.length * 2;

  // A section word at the heading size is always kept: dropping a real section
  // ("Professional Summary" among caps headings) would lose its facts.
  return unique.filter(
    (c) => Math.abs(c.sizePt - size) <= 0.5 && (SECTION_WORD.test(c.text) || !caps || isCaps(c.text)),
  );
}
