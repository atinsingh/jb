import { PDFDocument, PDFFont, PDFPage, StandardFonts } from 'pdf-lib';
import { extractPdfLayout } from './pdf-layout';

const PAGE_WIDTH = 612;
const PAGE_RIGHT = 558; // 612 - 54pt margin

// 1x1 transparent PNG.
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

type Draw = (page: PDFPage, fonts: Fonts) => void;

/** `top` is measured from the top of the page, like a reader would see it. */
function line(page: PDFPage, font: PDFFont, str: string, x: number, top: number, size: number) {
  page.drawText(str, { x, y: page.getHeight() - top, size, font });
}

async function makePdf(family: 'helvetica' | 'times', draw: Draw, extra?: (doc: PDFDocument, page: PDFPage) => Promise<void>) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE_WIDTH, 792]);
  const fonts: Fonts =
    family === 'helvetica'
      ? { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) }
      : { regular: await doc.embedFont(StandardFonts.TimesRoman), bold: await doc.embedFont(StandardFonts.TimesRomanBold) };
  draw(page, fonts);
  if (extra) await extra(doc, page);
  return Buffer.from(await doc.save());
}

describe('extractPdfLayout', () => {
  it('reads a single-column Letter résumé: headings, bullets, header alignment and margins', async () => {
    const bytes = await makePdf('helvetica', (page, f) => {
      const centred = (str: string, top: number, size: number, font: PDFFont) =>
        line(page, font, str, (PAGE_WIDTH - font.widthOfTextAtSize(str, size)) / 2, top, size);
      centred('Ada Lovelace', 60, 20, f.bold);
      centred('ada@example.com | 555-0100 | London', 84, 10, f.regular);
      line(page, f.bold, 'SUMMARY', 54, 120, 12);
      line(page, f.regular, 'Experienced engineer who builds things.', 54, 136, 10);
      line(page, f.bold, 'EXPERIENCE', 54, 170, 12);
      line(page, f.bold, 'Senior Engineer, Acme', 54, 186, 10);
      line(page, f.regular, 'Jan 2020 – Present', PAGE_RIGHT - f.regular.widthOfTextAtSize('Jan 2020 – Present', 10), 186, 10);
      line(page, f.regular, '• Built the payments service', 54, 202, 10);
      line(page, f.regular, '• Led a team of four', 54, 218, 10);
      line(page, f.bold, 'EDUCATION', 54, 250, 12);
      line(page, f.regular, 'University of Somewhere', 54, 266, 10);
      line(page, f.bold, 'SKILLS', 54, 300, 12);
      line(page, f.regular, 'Languages: English, French', 54, 316, 10);
    });

    const layout = await extractPdfLayout(bytes);

    expect(layout.source).toBe('pdf');
    expect(layout.pageCount).toBe(1);
    expect(layout.paper).toEqual({ widthPt: 612, heightPt: 792 });
    expect(layout.sections).toEqual(['SUMMARY', 'EXPERIENCE', 'EDUCATION', 'SKILLS']);
    expect(layout.headingFont.uppercase).toBe(true);
    expect(layout.bullet).toBe('•');
    expect(layout.headerAlign).toBe('center');
    expect(layout.columns).toBe(1);
    expect(layout.images).toBe(0);
    expect(layout.bodyFont).toEqual({ family: 'Helvetica', sizePt: 10 });
    expect(layout.nameFont.sizePt).toBe(20);
    expect(layout.marginsPt.left).toBeCloseTo(54, 0);
    expect(layout.marginsPt.right).toBeCloseTo(54, 0);
  });

  it('detects a two-column layout with a sidebar', async () => {
    const bytes = await makePdf('helvetica', (page, f) => {
      line(page, f.bold, 'Jane Doe', 40, 60, 20);
      for (let i = 0; i < 9; i++) {
        const top = 130 + i * 16;
        line(page, f.regular, `Skill ${i}`, 40, top, 10);
        line(page, f.regular, 'Built a billing migration tool', 300, top, 10);
      }
    });

    const layout = await extractPdfLayout(bytes);

    expect(layout.columns).toBe(2);
  });

  it('counts embedded images', async () => {
    const bytes = await makePdf(
      'helvetica',
      (page, f) => line(page, f.bold, 'Grace Hopper', 54, 60, 20),
      async (doc, page) => {
        const png = await doc.embedPng(Buffer.from(PNG_1X1, 'base64'));
        page.drawImage(png, { x: 500, y: page.getHeight() - 90, width: 40, height: 40 });
      },
    );

    const layout = await extractPdfLayout(bytes);

    expect(layout.images).toBe(1);
  });

  it('detects mixed-case headings by their larger size in a Times document', async () => {
    const bytes = await makePdf('times', (page, f) => {
      line(page, f.bold, 'Grace Hopper', 54, 60, 18);
      line(page, f.regular, 'Work History', 54, 100, 14);
      line(page, f.regular, 'Analyst at Initech, 2018 to 2021.', 54, 122, 10);
      line(page, f.regular, 'Education', 54, 150, 14);
      line(page, f.regular, 'State University, 2018.', 54, 172, 10);
    });

    const layout = await extractPdfLayout(bytes);

    expect(layout.sections).toEqual(['Work History', 'Education']);
    expect(layout.headingFont).toEqual({ sizePt: 14, bold: false, uppercase: false });
    expect(layout.bodyFont).toEqual({ family: 'Times', sizePt: 10 });
  });

  it('rejects a PDF with no readable text', async () => {
    const blank = await makePdf('helvetica', () => undefined);
    const empty = Buffer.from(await (await PDFDocument.create()).save());

    await expect(extractPdfLayout(blank)).rejects.toThrow('No readable text');
    await expect(extractPdfLayout(empty)).rejects.toThrow('No readable text');
  });

  it('counts an image nested inside a form XObject', async () => {
    const bytes = await makePdf(
      'helvetica',
      (page, f) => line(page, f.bold, 'Grace Hopper', 54, 60, 20),
      async (doc, page) => {
        const png = await doc.embedPng(Buffer.from(PNG_1X1, 'base64'));
        const source = doc.addPage([100, 100]);
        source.drawImage(png, { x: 0, y: 0, width: 100, height: 100 });
        const form = await doc.embedPage(source);
        doc.removePage(doc.getPageCount() - 1);
        page.drawPage(form, { x: 400, y: 600, width: 100, height: 100 });
      },
    );

    const layout = await extractPdfLayout(bytes);

    expect(layout.images).toBe(1);
  });

  it('detects a narrow sidebar of short skill words that sits on the right margin', async () => {
    const bytes = await makePdf('helvetica', (page, f) => {
      line(page, f.bold, 'Jane Doe', 54, 60, 20);
      const skills = ['Python', 'Docker', 'Kubernetes', 'Terraform', 'Tableau', 'Figma', 'Jenkins'];
      skills.forEach((skill, i) => {
        const top = 130 + i * 16;
        line(page, f.regular, 'Led a platform rewrite for the team', 54, top, 10);
        line(page, f.regular, skill, 500, top, 10);
      });
    });

    const layout = await extractPdfLayout(bytes);

    expect(layout.columns).toBe(2);
  });

  it('keeps margins finite, non-negative and rounded to a tenth of a point when text bleeds off the page', async () => {
    const bytes = await makePdf('helvetica', (page, f) => {
      line(page, f.regular, 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do', -20, 54.9, 10);
      line(page, f.regular, 'Body text inside the page', 54, 90, 10);
    });

    const { marginsPt } = await extractPdfLayout(bytes);

    expect(marginsPt.left).toBeGreaterThanOrEqual(0);
    expect(marginsPt.top).toBe(54.9);
    for (const value of Object.values(marginsPt)) {
      expect(Number.isFinite(value) && value >= 0).toBe(true);
      expect(value).toBe(Math.round(value * 10) / 10);
    }
  });

  it('reads at most ten pages while still reporting the real page count', async () => {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const png = await doc.embedPng(Buffer.from(PNG_1X1, 'base64'));
    const pages = Array.from({ length: 11 }, () => doc.addPage([PAGE_WIDTH, 792]));
    pages.forEach((page, i) => line(page, regular, `Filler text on page ${i + 1}`, 54, 60, 10));
    line(pages[10], bold, 'HOBBIES', 54, 120, 12);
    pages[10].drawImage(png, { x: 500, y: 600, width: 40, height: 40 });

    const layout = await extractPdfLayout(Buffer.from(await doc.save()));

    expect(layout.pageCount).toBe(11);
    expect(layout.sections).not.toContain('HOBBIES');
    expect(layout.images).toBe(0);
  });
});
