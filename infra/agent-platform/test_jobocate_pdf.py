"""Run inside the sandbox image (python-docx, pdfminer, poppler):

MSYS_NO_PATHCONV=1 docker run --rm --network none -v "C:/Users/Pragra/Desktop/product/jb/infra/agent-platform:/t:ro" -w /tmp \
  jobocate/resume-harness:latest python -B /t/test_jobocate_pdf.py

The PDFs are written by hand below, so each test controls the exact glyph and rule positions.
"""

import io
import pathlib
import subprocess
import sys
import tempfile
import unittest

import docx
from docx.oxml.ns import qn

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import jobocate_docx as editor
import jobocate_pdf as pdf


def write_pdf(path, pages, to_unicode=None):
    """pages: [(drawing commands, extra page entries)]. /F1 is Helvetica, /F2 Helvetica-Bold, /Im1 a 4x4 picture."""
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b""]

    def add(body):
        objects.append(body)
        return len(objects)

    cmap = add(b"<< /Length %d >>\nstream\n" % len(to_unicode) + to_unicode + b"\nendstream") if to_unicode else None
    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica%s >>" % (b" /ToUnicode %d 0 R" % cmap if cmap else b""))
    bold = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
    image = add(b"<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 48 >>\n"
                b"stream\n" + b"\x80" * 48 + b"\nendstream")
    kids = []
    for drawing, extra in pages:
        data = drawing.encode("latin-1")
        stream = add(b"<< /Length %d >>\nstream\n" % len(data) + data + b"\nendstream")
        kids.append(add(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents %d 0 R /Resources << /Font << /F1 %d 0 R "
                        b"/F2 %d 0 R >> /XObject << /Im1 %d 0 R >> >> %s >>" % (stream, font, bold, image, extra.encode())))
    objects[1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % k for k in kids), len(kids))
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    path.write_bytes(bytes(out))
    return path


def text(x, y, size, words, bold=False, rgb="0 0 0"):
    words = words.replace("(", "\\(").replace(")", "\\)")
    return f"{rgb} rg BT /{'F2' if bold else 'F1'} {size} Tf 1 0 0 1 {x} {y} Tm ({words}) Tj ET\n"


def box(x, y, w, h, rgb="0 0 0"):
    return f"{rgb} rg {x} {y} {w} {h} re f\n"


def picture(x, y, w, h):
    return f"q {w} 0 0 {h} {x} {y} cm /Im1 Do Q\n"


def polygon(points, rgb="0 0 0"):
    """A filled path drawn with line segments only, as résumé builders often write a shaded bar."""
    return f"{rgb} rg " + " ".join(f"{x} {y} {'m' if n == 0 else 'l'}" for n, (x, y) in enumerate(points)) + " h f*\n"


def grid(xs, ys):
    """A ruled table: thin filled bars for the vertical and horizontal rules."""
    bottom, top, left, right = min(ys), max(ys), min(xs), max(xs)
    return "".join(box(x, bottom, 0.5, top - bottom) for x in xs) + "".join(box(left, y, right - left, 0.5) for y in ys)


def convert(pages, to_unicode=None):
    """Convert a hand-written PDF and return the Word file as python-docx sees it."""
    with tempfile.TemporaryDirectory() as tmp:
        source = write_pdf(pathlib.Path(tmp, "in.pdf"), pages, to_unicode)
        out = pathlib.Path(tmp, "out.docx")
        pdf.convert(source, out)
        return docx.Document(io.BytesIO(out.read_bytes()))


def all_text(document):
    return "".join(p.text for p in document.paragraphs)


class LinksTest(unittest.TestCase):
    def test_malformed_annotations_are_skipped(self):
        good = "<< /Subtype /Link /Rect [100 700 200 712] /A << /S /URI /URI (https://jobs.example) >> >>"
        broken = ["5", "[1 2]", "<< /Subtype /Link /Rect [0 0 10 10] /A << /S /URI /URI 7 >> >>",
                  "<< /Subtype /Link /Rect [0 0 10] /A << /S /URI /URI (https://short.example) >> >>"]
        with tempfile.TemporaryDirectory() as tmp:
            source = write_pdf(pathlib.Path(tmp, "in.pdf"), [("", "/Annots 5"), ("", "/Annots [" + " ".join(broken) + " " + good + "]")])
            self.assertEqual(pdf.links_of(source), [[], [(100, 700, 200, 712, "https://jobs.example")]])


class PictureTest(unittest.TestCase):
    def test_picture_is_cut_to_the_page_and_an_off_page_one_is_skipped(self):
        # Half of the first picture is past the right edge; the second one is entirely past it.
        drawing = text(40, 700, 12, "Jane Doe") + picture(500, 400, 200, 100) + picture(700, 100, 100, 100)
        document = convert([(drawing, "")])
        anchors = list(document.element.iter(qn("wp:anchor")))
        self.assertEqual(len(anchors), 1)
        extent = anchors[0].find(qn("wp:extent"))
        self.assertEqual((extent.get("cx"), extent.get("cy")), (str(112 * 12700), str(100 * 12700)))


class ConvertEdgeTest(unittest.TestCase):
    def test_left_margin_is_never_negative(self):
        document = convert([(text(-10, 700, 12, "Jane Doe") + text(40, 680, 10, "Second line of the page"), "")])
        self.assertGreaterEqual(document.sections[0].left_margin, 0)

    def test_zero_size_text_is_ignored(self):
        drawing = text(40, 700, 12, "Visible line") + "BT /F1 0 Tf 1 0 0 1 40 680 Tm (Hidden words) Tj ET\n"
        self.assertNotIn("Hidden", all_text(convert([(drawing, "")])))


class PictureOnTablePageTest(unittest.TestCase):
    def test_picture_on_a_page_that_only_holds_a_table_is_placed(self):
        table = grid([100, 200, 300], [700, 600, 500]) + text(110, 650, 10, "Degree") + text(210, 650, 10, "BSc")
        document = convert([(text(40, 700, 12, "Jane Doe"), ""), (table + picture(350, 400, 100, 100), "")])
        self.assertEqual(len(list(document.element.iter(qn("wp:anchor")))), 1)


class PictureAfterFullPageTest(unittest.TestCase):
    def test_picture_on_a_table_page_is_not_anchored_on_the_full_page_before(self):
        # Page one runs to the bottom, so page two's table follows it without a page break.
        lines = "".join(text(40, y, 10, f"Line {n}") for n, y in enumerate(range(740, 40, -14)))
        table = grid([100, 200, 300], [700, 600, 500]) + text(110, 650, 10, "Degree") + text(210, 650, 10, "BSc")
        document = convert([(lines, ""), (table + picture(350, 400, 100, 100), "")])
        anchored = [p.text for p in document.paragraphs if p._p.findall(".//" + qn("wp:anchor"))]
        self.assertEqual(anchored, [""])


class BannerTest(unittest.TestCase):
    def test_light_text_keeps_a_tall_dark_banner_and_dark_text_does_not(self):
        drawing = (box(40, 600, 530, 100, "0.1 0.2 0.4") + text(50, 640, 14, "PROFILE", rgb="1 1 1")
                   + box(40, 300, 530, 100, "0.9 0.9 0.9") + text(50, 340, 10, "Skills")
                   + text(40, 250, 10, "Experienced engineer who builds billing and payment systems for growing product teams."))
        document = convert([(drawing, "")])
        fills = {p.text: p._p.xpath("./w:pPr/w:shd/@w:fill") for p in document.paragraphs if p.text in ("PROFILE", "Skills")}
        self.assertEqual(fills, {"PROFILE": ["1A3366"], "Skills": []})


class PolygonBarTest(unittest.TestCase):
    def test_shaded_bar_drawn_as_a_polygon_is_a_fill_but_a_diamond_is_not(self):
        # Five points, one of them on the bottom edge, as in the résumé: four points would come out as a rectangle.
        bar = polygon([(300, 675), (40, 675), (40, 695), (572, 695), (572, 675)], "0.8 0.9 1")
        diamond = polygon([(300, 650), (400, 665), (500, 650), (400, 635)], "1 0 0")
        drawing = bar + text(50, 680, 12, "Executive Summary") + diamond + text(310, 645, 10, "Diamond note")
        document = convert([(drawing, "")])
        fills = {p.text: p._p.xpath("./w:pPr/w:shd/@w:fill") for p in document.paragraphs}
        self.assertEqual(fills["Executive Summary"], ["CCE6FF"])
        self.assertEqual(fills["Diamond note"], [])

    def test_shaded_bar_keeps_its_height_and_width(self):
        def area(path):
            """Edges of everything painted in the bar's colour, in points."""
            ppm = subprocess.run(["pdftoppm", "-r", "72", "-aa", "no", "-aaVector", "no", str(path)], capture_output=True, check=True).stdout
            _, size, _, pixels = ppm.split(b"\n", 3)
            width = int(size.split()[0])
            hits = [divmod(i // 3, width) for i in range(0, len(pixels), 3) if pixels[i + 2] == 255 and abs(pixels[i] - 204) < 3]
            return [f(h[k] for h in hits) for k in (0, 1) for f in (min, max)]

        with tempfile.TemporaryDirectory() as tmp:
            lines = "".join(text(40, y, 10, "Built the billing platform and ran the support desk for nine years in a row, every day") for y in (740, 660, 640))
            source = write_pdf(pathlib.Path(tmp, "in.pdf"), [(lines + box(40, 675, 420, 22, "0.8 0.9 1") + text(44, 682, 12, "Executive Summary"), "")])
            made = pathlib.Path(tmp, "out.docx")
            pdf.convert(str(source), str(made))
            editor.render(made)
            for was, now in zip(area(source), area(made.with_suffix(".pdf"))):
                self.assertAlmostEqual(was, now, delta=1.5)


class TableEdgeTest(unittest.TestCase):
    def test_glyph_on_a_table_edge_lands_in_a_cell(self):
        def glyph(words, x0, x1, y):
            return pdf.Glyph(words, x0, x1, y, 10, ("Arial", False, False, False), "000000")

        rules = [(40, 300, y, 0.5, "000000") for y in (700, 680, 660)]
        uprights = [(x, 660, 700) for x in (40, 170, 300)]
        glyphs = [glyph("Degree", 60, 100, 690), glyph("X", 295, 305, 685), glyph("Y", 100, 110, 697)]
        page = pdf.Page(612, 792, glyphs, rules, uprights, [], [])
        tables = pdf.tables_of(page, 0)
        self.assertEqual(len(tables), 1)
        words = sorted(c.words for rows in tables[0].cells.values() for r in rows for c in r.cells)
        self.assertEqual(words, ["Degree", "X", "Y"])
        self.assertEqual(page.glyphs, [])


SIDEBAR_ITEMS = ["Python", "AWS", "Toronto", "Docker", "Kubernetes", "Terraform"]
SIDEBAR_LINES = [
    "Led the migration of billing services to the new payments platform.",
    "Built the reconciliation jobs that close the ledger every night.",
    "Mentored four engineers on testing, code review and on-call habits.",
    "Cut cloud spend by a third by right-sizing the batch processing fleet.",
    "Designed the event schema that every downstream team now consumes.",
    "Ran the quarterly reliability reviews and owned the incident follow-ups.",
    "Partnered with product on pricing experiments and rollout plans.",
    "Wrote the runbooks that let support resolve most tickets without paging.",
    "Introduced contract tests between the ordering and invoicing services.",
    "Set up dashboards that track error budgets for each customer-facing API.",
    "Hired and onboarded six engineers across two time zones over the year.",
]


class ColumnsTest(unittest.TestCase):
    def test_sidebar_with_short_items_beside_running_text_is_refused(self):
        drawing = "".join(text(220, 700 - 14 * n, 10, line) + (text(40, 700 - 14 * n, 10, SIDEBAR_ITEMS[n]) if n < len(SIDEBAR_ITEMS) else "")
                          for n, line in enumerate(SIDEBAR_LINES))
        with self.assertRaisesRegex(pdf.Unsupported, "side-by-side columns"):
            convert([(drawing, "")])

    def test_label_value_rows_with_wrapped_values_convert(self):
        drawing, y = "", 700
        for label, value, more in [("Languages:", "English, French, German", "and Spanish for client work."),
                                   ("Frameworks:", "Django, Flask, FastAPI", "plus Express for the internal tools."),
                                   ("Cloud:", "AWS, GCP, Azure", "with Terraform for infrastructure."),
                                   ("Tools:", "Git, Docker, Jenkins", "and Grafana for monitoring.")]:
            drawing += text(40, y, 10, label) + text(160, y, 10, value) + text(160, y - 14, 10, more)
            y -= 36
        self.assertIn("Languages:", all_text(convert([(drawing, "")])))

    def test_dates_at_the_right_margin_convert(self):
        drawing, y = "", 700
        for role, dates, bullets in [("Senior Engineer, Acme Corp", "2020 - 2024", ["Built billing services", "Ran the on-call rota"]),
                                     ("Engineer, Globex", "2018 - 2020", ["Shipped the reporting API"])]:
            drawing += text(40, y, 11, role, bold=True) + text(470, y, 10, dates)
            for bullet in bullets:
                y -= 14
                drawing += text(40, y, 10, "\xb7") + text(52, y, 10, bullet)
            y -= 30
        self.assertIn("Built billing services", all_text(convert([(drawing, "")])))

    def test_dates_in_a_left_column_with_the_role_beside_them_convert(self):
        drawing, y = "", 700
        for dates, role, bullets in [("2020 - 2024", "Senior Engineer, Acme Corp", ["Built billing services", "Ran the on-call rota"]),
                                     ("2018 - 2020", "Engineer, Globex", ["Shipped the reporting API"])]:
            drawing += text(40, y, 10, dates) + text(160, y, 11, role, bold=True)
            for bullet in bullets:
                y -= 14
                drawing += text(160, y, 10, "\xb7") + text(172, y, 10, bullet)
            y -= 30
        self.assertIn("Shipped the reporting API", all_text(convert([(drawing, "")])))

    def test_competencies_in_aligned_columns_convert(self):
        drawing, y = "", 700
        for row in [("Python", "Leadership", "Cloud"), ("Pandas", "Mentoring", "Azure"), ("SQL", "Hiring", "Terraform")]:
            drawing += text(40, y, 10, row[0]) + text(220, y, 10, row[1]) + text(400, y, 10, row[2])
            y -= 14
        self.assertIn("Pandas", all_text(convert([(drawing, "")])))


class FontTest(unittest.TestCase):
    def test_installed_matches_whole_family_names(self):
        default = subprocess.run(["fc-match", "-f", "%{family}", "sans"], capture_output=True, text=True).stdout.split(",")[0]
        self.assertTrue(pdf.installed(default))
        self.assertFalse(pdf.installed("A"))


class ControlCharacterTest(unittest.TestCase):
    def test_a_control_character_in_glyph_text_is_dropped(self):
        # The font maps code 0x41 to U+0001, as a broken ToUnicode map does.
        to_unicode = (b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange "
                      b"1 beginbfchar <41> <0001> endbfchar endcmap end")
        self.assertEqual(all_text(convert([(text(40, 700, 12, "AB"), "")], to_unicode)), "B")

    def test_a_control_character_in_a_link_target_is_dropped(self):
        link = "<< /Subtype /Link /Rect [95 700 200 712] /A << /S /URI /URI (https://jobs.example/\x01x) >> >>"
        document = convert([(text(100, 702, 10, "Portfolio"), "/Annots [" + link + "]")])
        targets = [document.part.rels[node.get(qn("r:id"))].target_ref for node in document.element.iter(qn("w:hyperlink"))]
        self.assertEqual(targets, ["https://jobs.example/x"])


class RefusalTest(unittest.TestCase):
    def test_more_than_ten_pages_is_refused(self):
        pages = [(text(40, 700, 12, f"Page {n}"), "") for n in range(11)]
        with self.assertRaisesRegex(pdf.Unsupported, "more than 10 pages"):
            convert(pages)

    def test_pdf_without_selectable_text_is_refused(self):
        with self.assertRaisesRegex(pdf.Unsupported, "no selectable text"):
            convert([(box(40, 40, 100, 100) + picture(40, 200, 100, 100), "")])

    def test_one_large_table_is_refused(self):
        drawing = grid([100, 200, 300], [700, 600, 500]) + text(110, 650, 10, "Degree") + text(210, 650, 10, "BSc")
        with self.assertRaisesRegex(pdf.Unsupported, "one large table"):
            convert([(drawing, "")])


if __name__ == "__main__":
    unittest.main()
