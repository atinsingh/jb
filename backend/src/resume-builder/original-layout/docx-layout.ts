import { OriginalLayout, SECTION_WORD } from './original-layout.types';
import { consistentHeadings } from './headings';
import { readZipEntries } from './zip-entries';

interface Run {
  text: string;
  bold: boolean;
  sz?: number;
}

interface Para {
  text: string;
  style?: string;
  numbered: boolean;
  numId?: string;
  jc?: string;
  runs: Run[];
}

interface Style {
  name: string;
  rPr: string;
  pPr: string;
}

/** One top-level XML element: its opening tag and inner XML (empty when self-closing). */
interface Element {
  start: number;
  end: number;
  open: string;
  inner: string;
}

const EMPTY_STYLE: Style = { name: '', rPr: '', pPr: '' };
const WANTED = new Set(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/theme/theme1.xml']);
const MAX_XML_BYTES = 4 * 1024 * 1024;

/** Reads the layout of a Word résumé from its XML parts, without any AI. */
export async function extractDocxLayout(bytes: Buffer): Promise<OriginalLayout> {
  const { names, entries } = readZipEntries(bytes, (name) => WANTED.has(name));
  const part = (name: string): string => {
    const data = entries.get(name);
    if (!data) return '';
    if (data.length > MAX_XML_BYTES) throw new Error(`${name} is too large to read`);
    return data.toString('utf8');
  };
  // Text boxes are stored twice (mc:Choice and an mc:Fallback copy); read one.
  const doc = withoutElements(part('word/document.xml'), 'mc:Fallback');
  if (!doc) throw new Error('Not a Word document: word/document.xml is missing');

  const stylesXml = part('word/styles.xml');
  const styles = parseStyles(stylesXml);
  const styleOf = (p: Para): Style => styles.get(p.style ?? 'Normal') ?? EMPTY_STYLE;
  const normal = styles.get('Normal') ?? EMPTY_STYLE;
  const defaultRPr = rPrOf(firstInner(stylesXml, 'w:docDefaults'));
  const bodySize = sizeOf(normal.rPr) ?? sizeOf(defaultRPr) ?? 11;

  const paras = paragraphsOf(doc);
  const nonEmpty = paras.filter((p) => p.text.length > 0);
  const name: Para = nonEmpty[0] ?? { text: '', numbered: false, runs: [] };

  const skipped = new Set<Para>([name]);
  for (const q of nonEmpty.slice(1)) {
    if (!isContactLine(q.text)) break;
    skipped.add(q);
  }

  const isHeadingStyle = (id?: string): boolean =>
    !!id && (/^heading[1-3]$/i.test(id) || /^heading [1-3]$/i.test(styles.get(id)?.name ?? ''));
  const isHeading = (q: Para): boolean => {
    if (skipped.has(q) || q.numbered || !q.text) return false;
    if (isHeadingStyle(q.style)) return q.text.split(/\s+/).length <= 6 && q.text.length <= 60;
    if (q.text.split(/\s+/).length > 5 || q.text.length > 40 || q.text.endsWith('.')) return false;
    const letters = q.text.replace(/[^A-Za-z]/g, '').length;
    const allCaps = letters >= 3 && q.text === q.text.toUpperCase();
    const emphasised = allBold(q) || isBold(styleOf(q).rPr) || sizeOfPara(q) > bodySize + 0.5;
    // A bold job title or company is not a section, so bold alone needs a
    // section word; capitals or a larger size mark a custom heading.
    return (SECTION_WORD.test(q.text) && (emphasised || allCaps)) || (allCaps && emphasised);
  };
  const sizeOfPara = (p: Para): number => p.runs.find((r) => r.sz !== undefined && r.text.trim())?.sz ?? sizeOf(styleOf(p).rPr) ?? bodySize;
  const boldOfPara = (p: Para): boolean => p.runs.some((r) => r.bold && r.text.trim()) || isBold(styleOf(p).rPr);
  const headings = consistentHeadings(
    paras.filter(isHeading).map((para) => ({ para, text: para.text, sizePt: sizeOfPara(para) })),
  ).map((c) => c.para);

  const first = headings[0];
  const headingFont = first
    ? {
        sizePt: sizeOfPara(first),
        bold: boldOfPara(first),
        uppercase: headings.every((h) => h.text === h.text.toUpperCase()),
      }
    : { sizePt: bodySize, bold: false, uppercase: false };

  const nameJc = name.jc ?? /<w:jc w:val="([^"<>]+)"/.exec(styleOf(name).pPr)?.[1];
  const sectCols = each(/<w:cols\b[^<>]*>/g, doc).some((m) => Number(attr(m[0], 'num') ?? 1) >= 2);
  const sidebarTable = spans(doc, 'w:tbl').some((table) =>
    spans(table.inner, 'w:tr').some((row) => {
      const filledCells = spans(row.inner, 'w:tc').filter(
        (cell) => spans(cell.inner, 'w:p').filter((p) => parseParagraph(p.inner).text !== '').length >= 2,
      );
      return filledCells.length >= 2;
    }),
  );

  const pgSz = each(/<w:pgSz\b[^<>]*\/?>/g, doc).pop()?.[0] ?? '';
  const pgMar = each(/<w:pgMar\b[^<>]*\/?>/g, doc).pop()?.[0] ?? '';
  const pageSide = (name: string, fallback: number): number => {
    const v = points(pgSz, name, fallback);
    return v > 0 ? v : fallback;
  };

  const normalFonts = rFonts(normal.rPr);
  const fonts = normalFonts.ascii || normalFonts.theme ? normalFonts : rFonts(defaultRPr);
  const family = fonts.ascii ?? themeFont(part('word/theme/theme1.xml'), fonts.theme);

  return {
    source: 'docx',
    pageCount: 1 + each(/<w:br\b[^<>]*w:type="page"/g, doc).length,
    paper: { widthPt: pageSide('w', 612), heightPt: pageSide('h', 792) },
    marginsPt: {
      top: points(pgMar, 'top', 72),
      right: points(pgMar, 'right', 72),
      bottom: points(pgMar, 'bottom', 72),
      left: points(pgMar, 'left', 72),
    },
    bodyFont: { family, sizePt: bodySize },
    nameFont: { sizePt: sizeOfPara(name), bold: boldOfPara(name) },
    headingFont,
    headerAlign: nameJc === 'center' ? 'center' : 'left',
    sections: headings.map((h) => h.text),
    bullet: bulletGlyph(paras, part('word/numbering.xml')),
    columns: sectCols || sidebarTable ? 2 : 1,
    images: names.filter((n) => n.startsWith('word/media/') && !n.endsWith('/')).length,
  };
}

/**
 * Paragraphs in reading order. A text box's paragraphs are read on their own,
 * after the paragraph it is anchored in, so a heading set in a text box is not
 * merged with the anchor paragraph's text.
 */
function paragraphsOf(xml: string, depth = 0): Para[] {
  const out: Para[] = [];
  for (const p of spans(xml, 'w:p')) {
    out.push(parseParagraph(withoutElements(p.inner, 'w:txbxContent')));
    if (depth < 3) {
      for (const box of spans(p.inner, 'w:txbxContent')) out.push(...paragraphsOf(box.inner, depth + 1));
    }
  }
  return out;
}

function parseParagraph(inner: string): Para {
  const pPr = firstInner(inner, 'w:pPr');
  const runs = spans(inner, 'w:r').map((r) => {
    const rPr = rPrOf(r.inner);
    const text = each(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>/g, r.inner)
      .map((t) => unescapeXml(t[1] ?? ''))
      .join('');
    return { text, bold: isBold(rPr), sz: sizeOf(rPr) };
  });
  return {
    text: normaliseText(runs.map((r) => r.text).join('')),
    style: /<w:pStyle w:val="([^"<>]+)"/.exec(pPr)?.[1],
    numbered: /<w:numPr>/.test(pPr),
    numId: /<w:numId w:val="(\d+)"/.exec(pPr)?.[1],
    jc: /<w:jc w:val="([^"<>]+)"/.exec(pPr)?.[1],
    runs,
  };
}

function parseStyles(xml: string): Map<string, Style> {
  const map = new Map<string, Style>();
  for (const s of spans(xml, 'w:style')) {
    const id = attr(s.open, 'styleId');
    if (id === undefined) continue;
    map.set(id, {
      name: /<w:name w:val="([^"<>]*)"/.exec(s.inner)?.[1] ?? '',
      rPr: rPrOf(s.inner),
      pPr: firstInner(s.inner, 'w:pPr'),
    });
  }
  return map;
}

function bulletGlyph(paras: Para[], numbering: string): string {
  const list = paras.find((p) => p.numbered && p.numId);
  const fromList = list?.numId ? listGlyph(numbering, list.numId) : undefined;
  if (fromList) return fromList;
  const marked = paras.find((p) => /^[•–\-▪◦*]/.test(p.text));
  return marked ? marked.text[0] : '';
}

function listGlyph(numbering: string, numId: string): string | undefined {
  const num = spans(numbering, 'w:num').find((n) => attr(n.open, 'numId') === numId);
  const abstractId = num ? /<w:abstractNumId w:val="(\d+)"/.exec(num.inner)?.[1] : undefined;
  if (!abstractId) return undefined;
  const abstract = spans(numbering, 'w:abstractNum').find((a) => attr(a.open, 'abstractNumId') === abstractId)?.inner ?? '';
  const lvl = spans(abstract, 'w:lvl').find((l) => attr(l.open, 'ilvl') === '0')?.inner ?? '';
  if (!/<w:numFmt w:val="bullet"/.test(lvl)) return undefined;
  return mapBullet(/<w:lvlText w:val="([^"<>]*)"/.exec(lvl)?.[1] ?? '');
}

/** Symbol-font bullets come through as private-use characters; map them to plain glyphs. */
function mapBullet(text: string): string {
  if (text === 'o') return '◦';
  if (text === '' || text === '§') return '▪';
  if (text === '' || /[-]/.test(text)) return '•';
  return text;
}

function isContactLine(text: string): boolean {
  const digits = (text.match(/\d/g) ?? []).length;
  return text.includes('@') || /[|•]/.test(text) || digits >= 7;
}

function allBold(p: Para): boolean {
  const withText = p.runs.filter((r) => r.text.trim());
  return withText.length > 0 && withText.every((r) => r.bold);
}

function rPrOf(s: string): string {
  return firstInner(s, 'w:rPr');
}

function sizeOf(rPr: string): number | undefined {
  const v = /<w:sz w:val="(\d+)"/.exec(rPr)?.[1];
  return v === undefined ? undefined : Number(v) / 2;
}

function isBold(rPr: string): boolean {
  const tag = /<w:b\b[^<>]*\/?>/.exec(rPr)?.[0];
  return !!tag && !/w:val="(0|false)"/.test(tag);
}

function rFonts(rPr: string): { ascii?: string; theme?: string } {
  const tag = /<w:rFonts\b[^<>]*\/?>/.exec(rPr)?.[0] ?? '';
  return { ascii: attr(tag, 'ascii'), theme: attr(tag, 'asciiTheme') };
}

function themeFont(theme: string, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const which = name.startsWith('major') ? 'major' : 'minor';
  const at = theme.indexOf(`<a:${which}Font>`);
  if (at === -1) return undefined;
  return /<a:latin typeface="([^"<>]*)"/.exec(theme.slice(at))?.[1];
}

/** Page or margin length in points from a single tag. Negative values are read as their magnitude. */
function points(tag: string, name: string, fallback: number): number {
  const v = attr(tag, name);
  const n = v === undefined ? NaN : Math.abs(Number(v)) / 20;
  return Number.isFinite(n) ? n : fallback;
}

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\bw:${name}="([^"<>]*)"`).exec(tag)?.[1];
}

const NAMED_ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g, (whole, entity: string) => {
    if (entity[0] !== '#') return NAMED_ENTITIES[entity];
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Untrusted text: control characters, tabs and newlines become spaces; whitespace collapses. */
function normaliseText(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Every top-level `<tag>` element of xml, found in one linear pass. Nested
 * same-name elements stay inside their parent. An unclosed element is dropped,
 * and the scan never revisits text, so hostile input cannot go quadratic.
 */
function spans(xml: string, tag: string): Element[] {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  const find = (needle: string, from: number): number => {
    const at = xml.indexOf(needle, from);
    return at === -1 ? Infinity : at;
  };
  const out: Element[] = [];
  let depth = 0;
  let start = 0;
  let innerStart = 0;
  let openTag = '';
  let i = 0;
  let o = find(open, 0);
  let c = find(close, 0);
  while (o !== Infinity || c !== Infinity) {
    if (o < i) o = find(open, i);
    if (c < i) c = find(close, i);
    if (o === Infinity && c === Infinity) break;
    if (o < c) {
      // `<w:p` must not match `<w:pPr>`, `<w:tbl` must not match `<w:tblPr>`.
      if (!/[\s>\/]/.test(xml.charAt(o + open.length))) {
        i = o + open.length;
        continue;
      }
      const gt = xml.indexOf('>', o);
      if (gt === -1) break;
      i = gt + 1;
      if (xml.charAt(gt - 1) === '/') {
        if (depth === 0) out.push({ start: o, end: i, open: xml.slice(o, i), inner: '' });
      } else {
        if (depth === 0) {
          start = o;
          innerStart = i;
          openTag = xml.slice(o, i);
        }
        depth++;
      }
    } else {
      i = c + close.length;
      if (depth > 0 && --depth === 0) out.push({ start, end: i, open: openTag, inner: xml.slice(innerStart, c) });
    }
  }
  return out;
}

/** Inner XML of the first `<tag>` element in xml, or ''. */
function firstInner(xml: string, tag: string): string {
  return spans(xml, tag)[0]?.inner ?? '';
}

function withoutElements(xml: string, tag: string): string {
  let out = '';
  let at = 0;
  for (const e of spans(xml, tag)) {
    out += xml.slice(at, e.start);
    at = e.end;
  }
  return out + xml.slice(at);
}

/** Every match of a global regex, as an array (avoids matchAll for older TS targets). */
function each(re: RegExp, s: string): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const g = re.global ? re : new RegExp(re.source, 'g');
  g.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = g.exec(s)) !== null) out.push(m);
  return out;
}
