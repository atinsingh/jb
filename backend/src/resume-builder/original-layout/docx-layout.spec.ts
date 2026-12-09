import { deflateRawSync } from 'zlib';
import { extractDocxLayout } from './docx-layout';
import { readZipEntries } from './zip-entries';

/** Minimal ZIP writer for tests. Entries flagged `deflate` use method 8, the rest are stored. CRC is left at 0 (the reader does not check it). */
function makeZip(entries: { name: string; data: Buffer; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = e.deflate ? deflateRawSync(e.data) : e.data;
    const method = e.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, raw);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(raw.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + raw.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

const STYLES = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style></w:styles>`;

const NUMBERING = `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const THEME = `<a:theme ${W}><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;

const LETTER = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="720" w:footer="720" w:gutter="0"/>';

function p(text: string, o: { bold?: boolean; sz?: number; jc?: string; style?: string; num?: boolean } = {}): string {
  const pPr = [
    o.style ? `<w:pStyle w:val="${o.style}"/>` : '',
    o.num ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '',
    o.jc ? `<w:jc w:val="${o.jc}"/>` : '',
  ].join('');
  const rPr = [o.bold ? '<w:b/>' : '', o.sz ? `<w:sz w:val="${o.sz}"/>` : ''].join('');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function documentXml(body: string, sectPr: string = `<w:sectPr>${LETTER}</w:sectPr>`): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${sectPr}</w:body></w:document>`;
}

function makeDocx(document: string, extra: Record<string, Buffer | string> = {}): Buffer {
  const parts: Record<string, Buffer | string> = {
    'word/document.xml': document,
    'word/styles.xml': STYLES,
    'word/numbering.xml': NUMBERING,
    'word/theme/theme1.xml': THEME,
    ...extra,
  };
  return makeZip(
    Object.entries(parts).map(([name, v]) => ({
      name,
      data: Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'),
      deflate: name === 'word/document.xml',
    })),
  );
}

describe('extractDocxLayout', () => {
  it('reads a one-column résumé: page, fonts, centred name, caps headings and bullets', async () => {
    const body = [
      p('Jane Doe', { bold: true, sz: 36, jc: 'center' }),
      p('jane@example.com | 555-123-4567', { jc: 'center' }),
      p('PROFESSIONAL SUMMARY', { bold: true }),
      p('Engineer with ten years of experience.'),
      p('EXPERIENCE', { bold: true }),
      p('Senior Engineer at Acme'),
      p('Built services', { num: true }),
      p('EDUCATION', { bold: true }),
      p('B.Sc. Computer Science'),
      p('SKILLS', { bold: true }),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout).toEqual({
      source: 'docx',
      pageCount: 1,
      paper: { widthPt: 612, heightPt: 792 },
      marginsPt: { top: 36, right: 36, bottom: 36, left: 36 },
      bodyFont: { family: 'Calibri', sizePt: 10.5 },
      nameFont: { sizePt: 18, bold: true },
      headingFont: { sizePt: 10.5, bold: true, uppercase: true },
      headerAlign: 'center',
      sections: ['PROFESSIONAL SUMMARY', 'EXPERIENCE', 'EDUCATION', 'SKILLS'],
      bullet: '•',
      columns: 1,
      images: 0,
    });
  });

  it('takes headings from Heading1 styles, keeping mixed case', async () => {
    const body = [
      p('Sam Lee'),
      p('Work History', { style: 'Heading1' }),
      p('Led a team of five engineers.'),
      p('Volunteer Work', { style: 'Heading1' }),
      p('Taught coding to teens.'),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['Work History', 'Volunteer Work']);
    expect(layout.headingFont.uppercase).toBe(false);
  });

  it('does not mistake bold job titles for sections, but keeps custom caps headings', async () => {
    const body = [
      p('Ada Byron', { bold: true, sz: 36 }),
      p('ada@example.com'),
      p('Experience', { bold: true }),
      p('Senior Engineer', { bold: true }),
      p('Acme Corp', { bold: true }),
      p('Shipped the billing rewrite.', { num: true }),
      p('OPEN SOURCE', { bold: true }),
      p('Maintainer of a parser library.'),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['Experience', 'OPEN SOURCE']);
  });

  it('counts two-column sections and embedded media', async () => {
    const body = [p('Lee Park', { bold: true, sz: 36 }), p('EXPERIENCE', { bold: true }), p('Did things.')].join('');
    const sect = `<w:sectPr>${LETTER}<w:cols w:num="2" w:space="720"/></w:sectPr>`;

    const layout = await extractDocxLayout(
      makeDocx(documentXml(body, sect), { 'word/media/image1.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]) }),
    );

    expect(layout).toMatchObject({ columns: 2, images: 1 });
  });

  it('does not count a word/media/ directory entry as an image', async () => {
    const body = p('Kim Ray', { bold: true, sz: 36 });

    const layout = await extractDocxLayout(makeDocx(documentXml(body), { 'word/media/': Buffer.alloc(0) }));

    expect(layout.images).toBe(0);
  });

  it('ignores a Heading1 paragraph longer than 60 characters and keeps short ones', async () => {
    const body = [
      p('Sam Lee'),
      p('Professional experience and leadership across many long-running engineering programs', { style: 'Heading1' }),
      p('Skills', { style: 'Heading1' }),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['Skills']);
  });

  it('normalises control characters, tabs and newlines in heading text', async () => {
    const body = [p('Sam Lee'), p('Work\n\tHistory', { style: 'Heading1' }), p('Led a team.')].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['Work History']);
  });

  it('uses the absolute value of negative margins and falls back on a zero page size', async () => {
    const sect =
      '<w:sectPr><w:pgSz w:w="0" w:h="0"/><w:pgMar w:top="-720" w:right="-1440" w:bottom="abc" w:left="-720" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

    const layout = await extractDocxLayout(makeDocx(documentXml(p('Jo Park'), sect)));

    expect(layout.paper).toEqual({ widthPt: 612, heightPt: 792 });
    expect(layout.marginsPt).toEqual({ top: 36, right: 72, bottom: 72, left: 36 });
  });

  it('reads a heading inside a nested text box without losing the outer paragraph', async () => {
    const textBox = `<w:p><w:r><w:drawing><w:txbxContent>${p('EXPERIENCE', { bold: true })}</w:txbxContent></w:drawing></w:r></w:p>`;
    const body = [p('Ali Kay', { bold: true, sz: 36 }), textBox, p('Built things.')].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['EXPERIENCE']);
  });

  it('reads text-box headings anchored in a paragraph that has its own text', async () => {
    const box = (heading: string) =>
      `<w:r><w:drawing><w:txbxContent>${p(heading, { bold: true, sz: 24 })}</w:txbxContent></w:drawing></w:r>`;
    const anchored = (text: string, heading: string) =>
      `<w:p><w:r><w:t>${text}</w:t></w:r>${box(heading)}</w:p>`;
    const body = [
      p('Ali Kay', { bold: true, sz: 36 }),
      anchored('Built payment services.', 'Experience'),
      anchored('Shipped the mobile app.', 'Education'),
      p('B.Sc. Computer Science'),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['Experience', 'Education']);
  });

  it('finishes quickly on 3000 unclosed paragraphs', async () => {
    const body = ('<w:p><w:r><w:t>' + 'x'.repeat(1000) + '</w:t></w:r>').repeat(3000);

    const started = Date.now();
    await extractDocxLayout(makeDocx(documentXml(body)));

    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('finishes quickly on a body of unterminated page breaks and tag openers', async () => {
    const body = p('Jo Park') + '<w:br w:type="page"' + '<w:br '.repeat(40000);

    const started = Date.now();
    await extractDocxLayout(makeDocx(documentXml(body, '')));

    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('drops an unclosed mc:Fallback without losing the rest of the document', async () => {
    const body = [
      p('Ali Kay', { bold: true, sz: 36 }),
      '<mc:Fallback>',
      p('EXPERIENCE', { bold: true }),
      p('Did things.'),
      p('EDUCATION', { bold: true }),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['EXPERIENCE', 'EDUCATION']);
    expect(layout.marginsPt).toEqual({ top: 36, right: 36, bottom: 36, left: 36 });
  });

  it('reads a text box stored in both mc:Choice and mc:Fallback as one heading', async () => {
    const box = `<w:p><w:r><w:drawing><w:txbxContent>${p('EXPERIENCE', { bold: true })}</w:txbxContent></w:drawing></w:r></w:p>`;
    const body = [
      p('Ali Kay', { bold: true, sz: 36 }),
      `<mc:AlternateContent><mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent>`,
      p('EDUCATION', { bold: true }),
    ].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.sections).toEqual(['EXPERIENCE', 'EDUCATION']);
  });

  it('counts a one-row, two-cell table of résumé text as two columns', async () => {
    const table = `<w:tbl><w:tr><w:tc>${p('Python and Go')}${p('Kubernetes')}</w:tc><w:tc>${p('English')}${p('French')}</w:tc></w:tr></w:tbl>`;
    const body = [p('Ali Kay', { bold: true, sz: 36 }), table].join('');

    const layout = await extractDocxLayout(makeDocx(documentXml(body)));

    expect(layout.columns).toBe(2);
  });

  it('rejects a document part that inflates past the entry limit', async () => {
    const bomb = makeZip([{ name: 'word/document.xml', data: Buffer.alloc(9 * 1024 * 1024), deflate: true }]);

    await expect(extractDocxLayout(bomb)).rejects.toThrow();
  });
});

describe('readZipEntries', () => {
  it('throws on a buffer that is not a zip', () => {
    expect(() => readZipEntries(Buffer.from('this is plain text, not an archive at all'), () => true)).toThrow();
  });

  it('lists every entry but inflates only the wanted ones', () => {
    const zip = makeZip([
      { name: 'a.txt', data: Buffer.from('hello'), deflate: true },
      { name: 'bomb.bin', data: Buffer.alloc(9 * 1024 * 1024), deflate: true },
    ]);

    const { names, entries } = readZipEntries(zip, (name) => name === 'a.txt');

    expect(names).toEqual(['a.txt', 'bomb.bin']);
    expect(entries.get('a.txt')?.toString()).toBe('hello');
    expect(entries.has('bomb.bin')).toBe(false);
  });
});
