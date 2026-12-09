import { PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from 'pdf-lib';
import { PDFExtract } from 'pdf.js-extract';
import { consistentHeadings } from './headings';
import { OriginalLayout, SECTION_WORD } from './original-layout.types';

const pdfExtract = new PDFExtract();

const MAX_PAGES = 10;
const MAX_FORM_DEPTH = 5;
const DEFAULT_BODY_SIZE_PT = 11;
const BULLET_GLYPHS = '•●▪■◦–-*➢►';
const BULLET_CANON: Record<string, string> = { '●': '•', '■': '▪' };
const CONTACT_RE = /@|\||•|\+?\d[\d\s().-]{6,}\d|linkedin/i;
/** A right-hand run that is a date or period, so it is not a second column. */
const DATE_RE =
  /\b(19|20)\d{2}\b|\b(present|current|now)\b|\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/i;

interface Item {
  x: number;
  y: number;
  width: number;
  height: number;
  str: string;
  fontName: string;
}

interface Line {
  y: number;
  items: Item[];
  text: string;
  size: number;
  left: number;
  right: number;
}

const round = (value: number, step: number) => Math.round(value / step) * step;
/** Rounds to one decimal without float noise (549 * 0.1 is 54.900000000000006). */
const tenth = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const sizeOf = (height: number) => (Number.isFinite(height) && height > 0 ? height : 0);
const isBoldFace = (baseFont: string) => /Bold|Black|Heavy|Semibold/i.test(baseFont);
const lettersOf = (text: string) => text.replace(/[^A-Za-z]/g, '');
/** Text from a PDF is untrusted: control characters and whitespace runs become single spaces. */
const normaliseText = (text: string) =>
  text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Items with no text or coordinates that cannot be placed on the page are dropped. */
const usable = (item: Item) =>
  typeof item.str === 'string' &&
  item.str.trim() !== '' &&
  Number.isFinite(item.x) &&
  Number.isFinite(item.y) &&
  Number.isFinite(item.width);

/** "TimesNewRomanPSMT" -> "Times New Roman"; "Helvetica-Bold" -> "Helvetica". */
function familyOf(baseFont: string): string {
  const head = baseFont.replace(/^[A-Z]{6}\+/, '').split(/[-,]/)[0].replace(/(PSMT|PS|MT)$/, '');
  return head.replace(/([a-z])([A-Z])/g, '$1 $2').trim() || baseFont;
}

type Context = PDFDocument['context'];

/** Counts Image XObjects, descending into Form XObjects. Each object is counted once. */
function countImages(context: Context, resources: PDFDict | undefined, depth: number, seen: Set<string>): number {
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  let count = 0;
  for (const [, ref] of xobjects?.entries() ?? []) {
    if (ref instanceof PDFRef) {
      if (seen.has(ref.tag)) continue;
      seen.add(ref.tag);
    }
    const obj = context.lookup(ref);
    const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : undefined;
    const subtype = dict?.get(PDFName.of('Subtype'));
    if (subtype === PDFName.of('Image')) {
      count++;
    } else if (subtype === PDFName.of('Form') && depth < MAX_FORM_DEPTH) {
      count += countImages(context, dict?.lookupMaybe(PDFName.of('Resources'), PDFDict), depth + 1, seen);
    }
  }
  return count;
}

/**
 * Reads the font names, image count and real page count straight from the PDF
 * objects, which pdf.js-extract does not expose. Only the first pages are walked.
 */
async function readResources(bytes: Buffer): Promise<{ pageCount: number; baseFonts: string[]; images: number }> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const baseFonts: string[] = [];
  const seen = new Set<string>();
  let images = 0;
  const pages = doc.getPages();
  for (const page of pages.slice(0, MAX_PAGES)) {
    const resources = page.node.Resources();
    const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);
    for (const [, ref] of fonts?.entries() ?? []) {
      const base = doc.context.lookupMaybe(ref, PDFDict)?.get(PDFName.of('BaseFont'));
      if (base instanceof PDFName) baseFonts.push(base.decodeText());
    }
    images += countImages(doc.context, resources, 0, seen);
  }
  return { pageCount: pages.length, baseFonts, images };
}

function mostCommon<T>(counts: Map<T, number>): T | undefined {
  let best: T | undefined;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

/** Groups items into lines by y (within 2pt), each line's items sorted left to right. */
function groupLines(items: Item[]): Line[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: Item[][] = [];
  for (const item of sorted) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last[0].y - item.y) <= 2) last.push(item);
    else groups.push([item]);
  }
  return groups.map((group) => {
    const parts = [...group].sort((a, b) => a.x - b.x);
    let text = '';
    let size = 0;
    let left = Infinity;
    let right = -Infinity;
    for (let i = 0; i < parts.length; i++) {
      const prev = parts[i - 1];
      const gap = prev ? parts[i].x - (prev.x + prev.width) : 0;
      text += prev && gap > 1 ? ' ' : '';
      text += parts[i].str;
      size = Math.max(size, sizeOf(parts[i].height));
      left = Math.min(left, parts[i].x);
      right = Math.max(right, parts[i].x + parts[i].width);
    }
    return { y: group[0].y, items: parts, text: normaliseText(text), size, left, right };
  });
}

/** Two side-by-side runs on one line, split at the widest gap; returns the right run. */
function splitRuns(line: Line): { rightX: number; rightText: string } | undefined {
  if (line.items.length < 2) return undefined;
  const span = line.right - line.left;
  let widest = 0;
  let splitAt = -1;
  for (let i = 1; i < line.items.length; i++) {
    const gap = line.items[i].x - (line.items[i - 1].x + line.items[i - 1].width);
    if (gap > widest) {
      widest = gap;
      splitAt = i;
    }
  }
  if (splitAt < 0 || widest <= 0.2 * span) return undefined;
  const right = line.items.slice(splitAt);
  return { rightX: right[0].x, rightText: normaliseText(right.map((p) => p.str).join(' ')) };
}

/** True when one page has six or more right-hand runs starting at the same x, not dates. */
function hasTwoColumns(lines: Line[]): boolean {
  const rightStarts: number[] = [];
  for (const line of lines) {
    const split = splitRuns(line);
    if (split && !DATE_RE.test(split.rightText)) rightStarts.push(split.rightX);
  }
  // Sorted, so the runs within 15pt of each start form a sliding window: linear, not quadratic.
  rightStarts.sort((a, b) => a - b);
  let lo = 0;
  let hi = 0;
  for (const x of rightStarts) {
    while (rightStarts[lo] < x - 15) lo++;
    while (hi < rightStarts.length && rightStarts[hi] <= x + 15) hi++;
    if (hi - lo >= 6) return true;
  }
  return false;
}

export async function extractPdfLayout(bytes: Buffer): Promise<OriginalLayout> {
  const extracted = await pdfExtract.extractBuffer(bytes, { lastPage: MAX_PAGES });
  const { pageCount, baseFonts, images } = await readResources(bytes);

  const pages = extracted.pages;
  const pageItems = pages.map((p) => (p.content as Item[]).filter(usable));
  const items = pageItems.flat();
  if (items.length === 0) throw new Error('No readable text');

  const page1 = pages[0];
  const paper = { widthPt: page1.pageInfo.width, heightPt: page1.pageInfo.height };

  // Body font: the size and face that carry the most text.
  const sizeCounts = new Map<number, number>();
  const faceCounts = new Map<string, number>();
  for (const item of items) {
    if (sizeOf(item.height) > 0) {
      const size = round(item.height, 0.5);
      sizeCounts.set(size, (sizeCounts.get(size) ?? 0) + item.str.length);
    }
    faceCounts.set(item.fontName, (faceCounts.get(item.fontName) ?? 0) + item.str.length);
  }
  const bodySize = mostCommon(sizeCounts) ?? DEFAULT_BODY_SIZE_PT;
  const bodyFace = mostCommon(faceCounts);

  const nonBold = baseFonts.filter((f) => !isBoldFace(f));
  const familyCounts = new Map<string, number>();
  for (const f of nonBold) familyCounts.set(familyOf(f), (familyCounts.get(familyOf(f)) ?? 0) + 1);
  const family = mostCommon(familyCounts) ?? (baseFonts[0] ? familyOf(baseFonts[0]) : undefined);
  const hasBoldFace = baseFonts.some(isBoldFace);
  const isBoldItem = (item: Item) => item.fontName !== bodyFace && hasBoldFace;

  // Margins: tightest edge over all read pages, with items clamped onto the page.
  let top = Infinity;
  let right = Infinity;
  let bottom = Infinity;
  let left = Infinity;
  pages.forEach((p, index) => {
    const { width, height } = p.pageInfo;
    for (const item of pageItems[index]) {
      const x0 = clamp(item.x, 0, width);
      const x1 = clamp(item.x + Math.max(item.width, 0), 0, width);
      const y = clamp(item.y, 0, height);
      left = Math.min(left, x0);
      right = Math.min(right, width - x1);
      top = Math.min(top, y);
      bottom = Math.min(bottom, height - y);
    }
  });
  const marginsPt = { top: tenth(top), right: tenth(right), bottom: tenth(bottom), left: tenth(left) };

  // Lines per page, in reading order.
  const pageLines = pageItems.map((pageItemsList) => groupLines(pageItemsList));
  const lines1 = pageLines[0];
  const nameLine = lines1[0];
  const nameItems = nameLine?.items ?? [];
  const nameIsBold = nameItems.length > 0 && nameItems.every(isBoldItem);
  const nameSize = nameLine && nameLine.size > 0 ? round(nameLine.size, 0.5) : bodySize;
  const headerAlign: 'left' | 'center' =
    nameLine && Math.abs((nameLine.left + nameLine.right) / 2 - paper.widthPt / 2) <= 0.05 * paper.widthPt ? 'center' : 'left';

  // Lines straight after the name that are contact details belong to the header, not to sections.
  const headerLines = new Set<Line>();
  if (nameLine) {
    for (const candidate of lines1.slice(1, 4)) {
      if (CONTACT_RE.test(candidate.text)) headerLines.add(candidate);
    }
  }

  const allLines = pageLines.flat();
  const candidates: Array<{ text: string; sizePt: number; bold: boolean }> = [];
  for (const line of allLines) {
    if (line === nameLine || headerLines.has(line)) continue;
    const text = line.text;
    const words = text.split(/\s+/).length;
    if (words > 5 || text.length > 40 || text.endsWith('.')) continue;
    const letters = lettersOf(text);
    const allCaps = letters.length >= 3 && letters === letters.toUpperCase();
    const bigger = line.size >= bodySize + 1;
    const hasBullet = BULLET_GLYPHS.includes(text.charAt(0));
    const otherFace = line.items.every((i) => i.fontName !== bodyFace) && !hasBullet;
    // A bold job title or company is not a section: a different face alone
    // needs a section word, while capitals with emphasis or a larger size
    // mark a custom heading.
    const heading = (SECTION_WORD.test(text) && (allCaps || otherFace)) || (allCaps && otherFace) || bigger;
    if (!heading) continue;
    if (candidates[candidates.length - 1]?.text === text) continue;
    candidates.push({ text, sizePt: round(line.size, 0.5), bold: line.items.every(isBoldItem) });
  }
  const sections: string[] = [];
  const headingSizes: Array<{ size: number; bold: boolean; text: string }> = [];
  for (const heading of consistentHeadings(candidates)) {
    sections.push(heading.text);
    headingSizes.push({ size: heading.sizePt, bold: heading.bold, text: heading.text });
  }

  const first = headingSizes[0];
  const headingFont = {
    sizePt: tenth(first ? first.size : bodySize),
    bold: first ? first.bold : false,
    uppercase: sections.length > 0 && sections.every((s) => lettersOf(s) === lettersOf(s).toUpperCase()),
  };

  // List glyph: most common first character among bulleted lines.
  const bulletCounts = new Map<string, number>();
  for (const line of allLines) {
    const first = line.text.charAt(0);
    if (!BULLET_GLYPHS.includes(first)) continue;
    const glyph = BULLET_CANON[first] ?? first;
    bulletCounts.set(glyph, (bulletCounts.get(glyph) ?? 0) + 1);
  }
  const bullet = mostCommon(bulletCounts) ?? '';

  // Two columns on any read page: page one is only checked below the name.
  const columnLines = pageLines.map((lines, index) =>
    index === 0 ? (nameLine ? lines.filter((l) => l.y > nameLine.y) : []) : lines,
  );
  const columns: 1 | 2 = columnLines.some((lines) => hasTwoColumns(lines)) ? 2 : 1;

  return {
    source: 'pdf',
    pageCount,
    paper,
    marginsPt,
    bodyFont: { family, sizePt: tenth(bodySize) },
    nameFont: { sizePt: tenth(nameSize), bold: nameIsBold },
    headingFont,
    headerAlign,
    sections,
    bullet,
    columns,
    images,
  };
}
