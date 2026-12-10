"""Run inside the sandbox image (needs python-docx, pdfminer, LibreOffice, poppler):

docker run --rm --network none -v "$PWD/infra/agent-platform:/t:ro" -w /tmp \
  jobocate/resume-harness:latest python -B /t/test_jobocate_docx.py
"""

import base64
import io
import os
import pathlib
import signal
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

import docx
from docx.enum.style import WD_STYLE_TYPE
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Pt, RGBColor
from lxml import etree
from pdfminer.high_level import extract_pages, extract_text
from pdfminer.layout import LTContainer, LTImage

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import jobocate_docx as editor
import jobocate_pdf as pdf


def sample():
    d = docx.Document()
    d.add_heading("Jane Doe", 1)
    p = d.add_paragraph()
    p.add_run("Acme Corp").bold = True
    p.add_run("\t")
    dates = p.add_run("2020 – 2024")
    dates.italic = True
    dates.font.color.rgb = RGBColor(200, 0, 0)
    for text in ("Built billing", "Ran support", "Wrote docs"):
        d.add_paragraph(text, style="List Bullet")
    table = d.add_table(1, 2)
    table.style = "Table Grid"
    table.cell(0, 0).text = "Degree"
    table.cell(0, 1).text = "BSc Computing"
    return d


def xml(document):
    return [etree.tostring(p) for p, _ in editor.paragraphs(document)]


def lines(document):
    return editor.view(document).splitlines()[1:]


class EditTest(unittest.TestCase):
    def test_view_numbers_every_paragraph_including_tables(self):
        self.assertEqual(lines(sample()), [
            "p1 (heading): Jane Doe",
            "p2: [[1]]Acme Corp[[tab]][[2]]2020 – 2024",
            "p3 (bullet): Built billing",
            "p4 (bullet): Ran support",
            "p5 (bullet): Wrote docs",
            "p6 (table cell): Degree",
            "p7 (table cell): BSc Computing",
        ])

    def test_unedited_text_changes_nothing(self):
        d = sample()
        before = etree.tostring(d.element)
        editor.apply(d, editor.view(d))
        self.assertEqual(etree.tostring(d.element), before)

    def test_reword_keeps_each_style_and_every_other_paragraph(self):
        d = sample()
        before = xml(d)
        text = editor.view(d).replace("Acme Corp", "Acme Inc").replace("2024", "2025")
        editor.apply(d, text)
        runs = d.paragraphs[1].runs
        self.assertEqual("".join(r.text for r in runs), "Acme Inc\t2020 – 2025")
        self.assertTrue(runs[0].bold)
        self.assertTrue(runs[-1].italic)
        self.assertEqual(str(runs[-1].font.color.rgb), "C80000")
        after = xml(d)
        self.assertEqual(before[:1] + before[2:], after[:1] + after[2:])

    def test_tab_and_hard_space_typed_inside_the_text_survive_an_edit(self):
        d = sample()
        # Some résumé builders write the tab character into the text instead of a tab element.
        p = d.add_paragraph()
        for text in ("Acme Corp", "\tToronto,\u00a0ON"):
            run = docx.oxml.OxmlElement("w:t")
            run.text = text
            p.add_run()._r.append(run)
        p.runs[1].italic = True
        self.assertIn("p8: [[1]]Acme Corp[[2]][[tab]]Toronto,\u00a0ON", lines(d))
        editor.apply(d, editor.view(d).replace("Acme Corp[[2]]", "Acme Inc[[2]]"))
        self.assertEqual(p.text, "Acme Inc\tToronto,\u00a0ON")

    def test_line_positioned_with_typed_spaces_stays_there(self):
        d = sample()
        p = d.add_paragraph("          References on request")
        editor.apply(d, editor.view(d).replace("on request", "available"))
        self.assertEqual(p.text, "          References available")

    def test_add_move_and_delete(self):
        d = sample()
        view = lines(d)
        view[3:5] = [view[4], "new like p3: Cut costs 20%"]
        editor.apply(d, "\n".join(view))
        self.assertEqual([p.text for p in d.paragraphs if p.style.name == "List Bullet"], ["Built billing", "Wrote docs", "Cut costs 20%"])

    def test_bad_edits_are_explained_not_applied(self):
        view = lines(sample())
        for broken, words in (
            (view + [view[0]], "more than once"),
            (view + ["p99: x"], "does not exist"),
            (view + ["loose text"], "must start with"),
            ([view[0], "p2: [[3]]Acme"], "does not exist"),
            (view[:2] + [view[6], *view[2:6]], "cannot be moved"),
        ):
            with self.assertRaisesRegex(editor.EditError, words):
                editor.apply(sample(), "\n".join(broken))

    def test_picture_marker_cannot_be_dropped(self):
        d = sample()
        # A field is kept whole, like a picture, because its text is computed.
        p = d.paragraphs[2]
        for kind in ("begin", "end"):
            mark = docx.oxml.OxmlElement("w:fldChar")
            mark.set(docx.oxml.ns.qn("w:fldCharType"), kind)
            p.add_run()._r.append(mark)
        self.assertIn("p3 (bullet): Built billing[[obj1]]", lines(d))
        with self.assertRaisesRegex(editor.EditError, "keep every"):
            editor.apply(d, editor.view(d).replace("billing[[obj1]]", "invoices"))

    def test_deleting_a_line_with_a_field_removes_all_of_it(self):
        link = ('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                '<w:r><w:instrText xml:space="preserve"> HYPERLINK "https://old.example" </w:instrText></w:r>'
                '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>old-site.example</w:t></w:r>'
                '<w:r><w:fldChar w:fldCharType="end"/></w:r>')
        for case in ("body", "table cell", "section break", "picture"):
            with self.subTest(case=case):
                d = docx.Document()
                d.add_paragraph("Jane Doe")
                p = d.add_table(1, 1).cell(0, 0).paragraphs[0] if case == "table cell" else d.add_paragraph()
                p.add_run("Portfolio: ")
                if case == "picture":
                    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:drawing/></w:r>'))
                else:
                    for el in list(parse_xml(f'<w:x {nsdecls("w")}>{link}</w:x>')):
                        p._p.append(el)
                if case == "section break":
                    p._p.get_or_add_pPr().append(parse_xml(f'<w:sectPr {nsdecls("w")}/>'))
                editor.apply(d, "\n".join(line for line in lines(d) if "Jane" in line))
                text = "".join(t.text or "" for t in d.element.body.iter(qn("w:t")))
                self.assertNotIn("old-site", text)
                self.assertNotIn("Portfolio", text)
                self.assertEqual(bool(d.element.body.findall(f".//{qn('w:drawing')}")), case == "picture")

    def test_editing_plain_text_keeps_the_underlined_blank_after_it(self):
        d = docx.Document()
        p = d.add_paragraph("Signature")
        p.add_run("\t").underline = True
        editor.apply(d, editor.view(d).replace("Signature", "Signed by"))
        self.assertEqual(p.text, "Signed by\t")
        self.assertEqual([bool(r.underline) for r in p.runs], [False, True])

    def test_editing_an_underlined_title_does_not_underline_the_tab_after_it(self):
        d = docx.Document()
        p = d.add_paragraph()
        p.add_run("Senior Engineer").underline = True
        p.add_run("\t")
        p.add_run("2020")
        editor.apply(d, editor.view(d).replace("Senior Engineer", "Lead Engineer"))
        self.assertEqual(p.text, "Lead Engineer\t2020")
        self.assertTrue(p.runs[0].underline)
        for run in p._p.iter(qn("w:r")):
            if run.find(qn("w:tab")) is not None:
                self.assertIsNone(run.find(f"{qn('w:rPr')}/{qn('w:u')}"))


BOX = """<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:drawing>
<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>1143000</wp:posOffset></wp:positionH>
<wp:positionV relativeFrom="page"><wp:posOffset>2000000</wp:posOffset></wp:positionV><wp:extent cx="2500000" cy="250000"/><wp:wrapNone/>
<wp:docPr id="9" name="Box"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/>
<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2500000" cy="250000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>
<wps:txbx><w:txbxContent><w:p><w:r><w:t>Skills</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"/></wps:wsp>
</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>"""


class PinnedHeadingTest(unittest.TestCase):
    """A heading fixed to the page must follow its section, not be covered by it."""

    def test_heading_moves_with_the_text_it_heads(self):
        d = docx.Document()
        first = d.add_paragraph("Jane Doe")
        first._p.append(docx.oxml.parse_xml(BOX))
        for text in ("First line", "Second line", "", "", "Python, Go"):
            d.add_paragraph(text)
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp, "base.docx")
            d.save(path)
            gap = lambda: {w: y for _, y, w in editor.printed(path)}
            before = gap()
            self.assertLess(before["Secondline"], before["Skills"])
            self.assertLess(before["Skills"], before["Python,Go"])
            editor.unpin(path)
            opened = docx.Document(path)
            self.assertEqual([line.split(": ")[1] for line in lines(opened)], ["Jane Doe", "First line", "Second line", "Skills", "Python, Go"])
            editor.apply(opened, "\n".join(line for line in lines(opened) if "First" not in line))
            opened.save(path)
            after = gap()
            self.assertLess(after["Skills"], before["Skills"] - 5)
            self.assertAlmostEqual(after["Python,Go"] - after["Skills"], before["Python,Go"] - before["Skills"], delta=2)


class PdfTest(unittest.TestCase):
    """A PDF becomes a Word file with real paragraphs, then renders with the same words."""

    def test_pdf_upload_is_editable(self):
        d = sample()
        d.styles["Normal"].font.name = "Arial"
        d.styles["Normal"].font.size = Pt(11)
        d.add_paragraph("Delivered a long sentence that wraps past the right margin so that the converter has to join two lines back together again.", style="List Bullet")
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                d.save("upload.docx")
                editor.render(pathlib.Path("upload.docx"))
                editor.open_upload(pathlib.Path("upload.pdf"))
                text = editor.TEXT.read_text(encoding="utf-8")
                self.assertIn("(bullet): Built billing\n", text)
                self.assertIn("(table cell): BSc Computing\n", text)
                self.assertIn("so that the converter has to join two lines back together again.\n", text)
                editor.TEXT.write_text(text.replace("Built billing", "Built invoicing"), encoding="utf-8")
                editor.build()
                self.assertTrue(pathlib.Path("build/resume.pdf").exists())
                self.assertIn("Built invoicing", [p.text for p in docx.Document("build/resume.docx").paragraphs])
            finally:
                os.chdir("/")

    def glyphs(self, y, *words):
        return [pdf.Glyph(c, x + 5 * i, x + 5 * i + 5, y, 10, ("Arial", False, False), "000000")
                for x, word in words for i, c in enumerate(word)]

    def test_value_close_to_a_long_label_keeps_its_column_but_justified_bullets_stay_whole(self):
        rows = pdf.rows_of(
            self.glyphs(700, (50, "Tools"), (150, "Git"))
            + self.glyphs(688, (50, "ProgrammingLanguag"), (150, "Java"))
            + self.glyphs(676, (50, "Cloud"), (150, "AWS"))
            + self.glyphs(664, (50, "•"), (62, "Proficientinphas"), (150, "of"), (165, "work")), 0)
        self.assertEqual([[c.words for c in r.cells] for r in rows],
                         [["Tools", "Git"], ["ProgrammingLanguag", "Java"], ["Cloud", "AWS"], ["Proficientinphas of work"]])

    def test_pdf_with_unreadable_text_is_refused_not_shortened(self):
        def char(text):
            c = mock.Mock(spec=pdf.LTChar, upright=True, x0=10, x1=15, size=10, matrix=(1, 0, 0, 1, 10, 700), fontname="Arial")
            c.get_text.return_value = text
            c.graphicstate = mock.Mock(ncolor=0)
            return c

        page = mock.Mock(width=612, height=792)
        with mock.patch.object(pdf, "extract_pages", return_value=[page]), mock.patch.object(pdf, "links_of", return_value=[]), \
             mock.patch.object(pdf, "flatten", return_value=[char("a")] * 100 + [char("(cid:7)")] * 40):
            with self.assertRaisesRegex(pdf.Unsupported, "can't be read"):
                pdf.read("x.pdf")


ALT = ('<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
       'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
       'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
       '<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:wsp><wps:txbx>'
       '<w:txbxContent><w:p><w:r><w:t>Skills box</w:t></w:r></w:p></w:txbxContent>'
       '</wps:txbx></wps:wsp></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>'
       '<w:p><w:r><w:t>Skills box</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback>'
       '</mc:AlternateContent></w:r>')

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==")


def package(changes=None):
    """The sample Word file as a zip, with some parts replaced or added."""
    base = io.BytesIO()
    sample().save(base)
    changes = dict(changes or {})
    out = io.BytesIO()
    with zipfile.ZipFile(base) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            dst.writestr(info.filename, changes.pop(info.filename, None) or src.read(info.filename))
        for name, data in changes.items():
            dst.writestr(name, data)
    return out.getvalue()


def part(name):
    return zipfile.ZipFile(io.BytesIO(package())).read(name)


def declare(part_name, content_type):
    """The sample's [Content_Types].xml with one more part declared."""
    return part("[Content_Types].xml").replace(
        b"</Types>", f'<Override PartName="/{part_name}" ContentType="{content_type}"/></Types>'.encode())


def encrypted(data):
    data = bytearray(data)
    for signature, offset in ((b"PK\x01\x02", 8), (b"PK\x03\x04", 6)):
        at = data.find(signature)
        while at != -1:
            data[at + offset] |= 1
            at = data.find(signature, at + 1)
    return bytes(data)


def field(instr):
    return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
            f'<w:r><w:instrText xml:space="preserve"> {instr} </w:instrText></w:r>'
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')


def pictures(node):
    found = 0
    for item in node:
        found += isinstance(item, LTImage)
        if isinstance(item, LTContainer):
            found += pictures(item)
    return found


class UploadSafetyTest(unittest.TestCase):
    def open_bytes(self, data):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                pathlib.Path("upload.docx").write_bytes(data)
                editor.open_upload(pathlib.Path("upload.docx"))
            finally:
                os.chdir(old)

    def test_untrusted_word_package_is_refused(self):
        self.open_bytes(package())
        document = part("word/document.xml")
        bomb = document.replace(b"<w:document", b'<!DOCTYPE w:document [<!ENTITY x "y">]><w:document', 1)
        rels = part("word/_rels/document.xml.rels")
        alt_rel = rels.replace(b"</Relationships>", b'<Relationship Id="rIdX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="https://evil.example/x.html" TargetMode="External"/></Relationships>')
        refused = {
            "not a zip": b"plain text",
            "entity": package({"word/document.xml": bomb}),
            "utf-16 doctype": package({"word/document.xml": bomb.decode().encode("utf-16")}),
            "macro part": package({"word/vbaProject.bin": b"\0"}),
            "altChunk": package({"word/document.xml": document.replace(b"</w:body>", b"<w:altChunk/></w:body>")}),
            "aFChunk relationship": package({"word/_rels/document.xml.rels": alt_rel}),
            "encrypted entry": encrypted(package()),
        }
        for name, data in refused.items():
            with self.subTest(name=name), self.assertRaisesRegex(pdf.Unsupported, "can't be opened safely"):
                self.open_bytes(data)
        for name, limit in (("MAX_ENTRIES", 3), ("MAX_XML", 1000), ("MAX_TOTAL", 1000)):
            with self.subTest(name=name), mock.patch.object(editor, name, limit), \
                 self.assertRaisesRegex(pdf.Unsupported, "can't be opened safely"):
                self.open_bytes(package())

    def test_macro_or_markup_under_another_name_is_refused_but_ordinary_parts_open(self):
        document = part("word/document.xml")
        bomb = document.replace(b"<w:document", b'<!DOCTYPE w:document [<!ENTITY x "y">]><w:document', 1)
        rels = part("word/_rels/document.xml.rels")
        vba_rel = rels.replace(b"</Relationships>", b'<Relationship Id="rIdV" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="macros.bin"/></Relationships>')
        refused = {
            "xml under a .dat name": package({"word/document.dat": bomb}),
            "xml under a .dat name behind spaces": package({"word/document.dat": b" " * 500 + bomb[bomb.index(b"<!DOCTYPE"):]}),
            "xml declared as xml on a .bin name": package({"word/data.bin": bomb, "[Content_Types].xml": declare("word/data.bin", "application/xml")}),
            "utf-32 doctype": package({"word/document.xml": bomb.decode().encode("utf-32")}),
            "vba by content type": package({"word/macros.bin": b"\0", "[Content_Types].xml": declare("word/macros.bin", "application/vnd.ms-office.vbaProject")}),
            "vba by relationship": package({"word/macros.bin": b"\0", "[Content_Types].xml": declare("word/macros.bin", "application/octet-stream"), "word/_rels/document.xml.rels": vba_rel}),
        }
        for name, data in refused.items():
            with self.subTest(name=name), self.assertRaisesRegex(pdf.Unsupported, "can't be opened safely"):
                self.open_bytes(data)
        # Visible words such as VBA or ActiveX, and ordinary media or custom XML, must still open.
        self.open_bytes(package({
            "word/document.xml": document.replace(b"Built billing", b"VBA developer, ActiveX, vbaProject"),
            "word/media/image2.png": PNG,
            "word/fonts/font1.odttf": b"\x89FONT" + bytes(range(256)),
            "customXml/item1.xml": b'<?xml version="1.0"?><note>VBA ActiveX vbaProject</note>',
        }))


class LinkTest(unittest.TestCase):
    def test_external_links_that_are_not_web_links_are_neutralised(self):
        d = docx.Document()
        targets = {
            "javascript:alert(1)": False, "file:///C:/x.exe": False, "\\\\server\\share\\x": False,
            "//evil.example/x": False, "https://example.com/a": True, "linkedin.com/in/x": True,
        }
        ids = {d.part.relate_to(target, RELATIONSHIP_TYPE.HYPERLINK, is_external=True): target for target in targets}
        package_rel = d.part.package.rels.get_or_add_ext_rel(RELATIONSHIP_TYPE.IMAGE, "https://evil.example/pic.png")
        editor.cut_external_links(d)
        for rid, target in ids.items():
            expected = target if targets[target] else "about:blank"
            self.assertEqual(d.part.rels[rid].target_ref, expected, target)
        self.assertEqual(d.part.package.rels[package_rel].target_ref, "about:blank")


class LinkedFileTest(unittest.TestCase):
    def test_fields_that_pull_in_local_files_render_nothing_from_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            text = pathlib.Path(tmp, "secret.txt")
            text.write_text("ZEBRAWORD", encoding="utf-8")
            picture = pathlib.Path(tmp, "pic.png")
            picture.write_bytes(PNG)
            d = docx.Document()
            for instr in (f'INCLUDETEXT "{text}"', f'INCLUDEPICTURE "{picture}"'):
                p = d.add_paragraph()
                for el in list(parse_xml(f'<w:x {nsdecls("w")}>{field(instr)}</w:x>')):
                    p._p.append(el)
            path = pathlib.Path(tmp, "f.docx")
            d.save(path)
            editor.render(path)
            out = path.with_suffix(".pdf")
            self.assertNotIn("ZEBRAWORD", extract_text(str(out)))
            self.assertEqual(sum(pictures(page) for page in extract_pages(str(out))), 0)


class RepairTest(unittest.TestCase):
    def test_new_line_copying_a_heading_lands_outside_the_table(self):
        d = docx.Document()
        table = d.add_table(1, 2)
        table.cell(0, 0).text = "Degree"
        table.cell(0, 1).text = "BSc Computing"
        d.add_heading("Skills", 1)
        view = lines(d)
        view.insert(2, "new like p3: Python")
        editor.apply(d, "\n".join(view))
        body = [p for p in d.paragraphs if p.text]
        self.assertEqual([p.text for p in body], ["Python", "Skills"])
        self.assertIs(body[0]._p.getprevious(), table._tbl)
        self.assertIs(body[0]._p.getnext(), body[1]._p)

    def test_line_moved_to_the_top_of_its_box_is_allowed(self):
        d = sample()
        view = lines(d)
        editor.apply(d, "\n".join([view[1], view[0], *view[2:]]))
        self.assertEqual([p.text for p in d.paragraphs][:2], ["Acme Corp\t2020 – 2024", "Jane Doe"])

    def test_text_box_is_kept_once_on_upload(self):
        d = docx.Document()
        d.add_paragraph("Body line")._p.append(parse_xml(ALT))
        with tempfile.TemporaryDirectory() as tmp:
            old = os.getcwd()
            os.chdir(tmp)
            try:
                d.save("upload.docx")
                editor.open_upload(pathlib.Path("upload.docx"))
                base = docx.Document("base.docx")
                self.assertEqual(list(base.element.iter(editor.MC_FALLBACK)), [])
                self.assertEqual(editor.view(base).count("Skills box"), 1)
            finally:
                os.chdir(old)

    def test_emptied_content_control_is_removed_whole(self):
        d = docx.Document()
        p = d.add_paragraph()
        p._p.append(parse_xml(f'<w:sdt {nsdecls("w")}><w:sdtPr/><w:sdtContent><w:r><w:t>Acme Corp</w:t></w:r></w:sdtContent></w:sdt>'))
        editor.apply(d, editor.view(d).replace("Acme Corp", "Acme Inc"))
        self.assertEqual([t.text for t in p._p.iter(qn("w:t"))], ["Acme Inc"])
        self.assertFalse([s for s in p._p.iter(qn("w:sdt")) if s.find(qn("w:sdtContent")) is None])

    def test_two_objects_in_one_content_control_keep_their_order(self):
        d = docx.Document()
        p = d.add_paragraph()
        p._p.append(parse_xml(
            f'<w:sdt {nsdecls("w")}><w:sdtPr/><w:sdtContent><w:r><w:sym w:font="Wingdings" w:char="F09F"/></w:r>'
            '<w:r><w:t>mid</w:t></w:r><w:r><w:sym w:font="Wingdings" w:char="F0A7"/></w:r></w:sdtContent></w:sdt>'))
        editor.apply(d, editor.view(d).replace("mid", "new"))
        seq = [e.tag.split("}")[1] + (":" + e.text if e.tag == qn("w:t") else "") for e in p._p.iter(qn("w:sym"), qn("w:t"))]
        self.assertEqual(seq, ["sym", "t:new", "sym"])

    def test_unpin_failure_leaves_the_upload_and_printed_cleans_up(self):
        d = docx.Document()
        d.add_paragraph("Jane Doe")._p.append(parse_xml(BOX))
        for text in ("First line", "Second line"):
            d.add_paragraph(text)
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp, "base.docx")
            d.save(path)
            original = path.read_bytes()
            with mock.patch.object(editor, "printed", side_effect=RuntimeError("render broke")):
                editor.unpin(path)
            self.assertEqual(path.read_bytes(), original)
            with mock.patch.object(editor.jobocate_pdf, "read", side_effect=pdf.Unsupported("boom")), \
                 self.assertRaises(pdf.Unsupported):
                editor.printed(path)
            self.assertFalse(path.with_suffix(".pdf").exists())

    def test_literal_double_brackets_survive_an_edit(self):
        d = docx.Document()
        p = d.add_paragraph("Ref [[1]] kept")
        editor.apply(d, editor.view(d).replace("kept", "saved"))
        self.assertEqual(p.text, "Ref [[1]] saved")

    def test_cyclic_style_inheritance_does_not_hang_the_view(self):
        d = docx.Document()
        a = d.styles.add_style("Loop A", WD_STYLE_TYPE.PARAGRAPH)
        b = d.styles.add_style("Loop B", WD_STYLE_TYPE.PARAGRAPH)
        a.base_style = b
        b.base_style = a
        d.add_paragraph("Looping", style=a)

        def stop(*_):
            raise TimeoutError("label() loops on cyclic styles")
        old = signal.signal(signal.SIGALRM, stop)
        signal.alarm(5)
        try:
            editor.view(d)
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, old)

    def test_control_characters_are_dropped_from_an_edit(self):
        d = sample()
        editor.apply(d, editor.view(d).replace("Acme Corp", "Acme\x01 Corp"))
        self.assertEqual(d.paragraphs[1].text, "Acme Corp\t2020 – 2024")

    def test_even_page_header_is_listed(self):
        d = docx.Document()
        section = d.sections[0]
        section.even_page_header.is_linked_to_previous = False
        section.even_page_header.paragraphs[0].text = "Even header words"
        self.assertTrue(any("Even header words" in line for line in lines(d)))

    def test_hint_in_brackets_must_match_the_document(self):
        view = lines(sample())
        edited = [line.replace("p6 (table cell)", "p6 (bullet)") for line in view]
        with self.assertRaisesRegex(editor.EditError, 'p6: "\\(bullet\\)" was "\\(table cell\\)"'):
            editor.apply(sample(), "\n".join(edited))
        omitted = [line.replace("p6 (table cell): ", "p6: ") for line in view]
        editor.apply(sample(), "\n".join(omitted + ["new like p6 (anything): Tail"]))

    def test_lines_swapped_inside_a_cell_or_after_a_table_move_in_place(self):
        d = docx.Document()
        d.add_paragraph("Jane Doe")
        table = d.add_table(1, 2)
        table.cell(0, 0).text = "Degree"
        table.cell(0, 0).add_paragraph("Masters")
        table.cell(0, 1).text = "BSc Computing"
        d.add_paragraph("Summary")
        d.add_paragraph("Experience")
        view = lines(d)
        editor.apply(d, "\n".join([view[0], view[2], view[1], view[3], view[5], view[4]]))
        self.assertEqual([line.split(": ", 1)[1] for line in lines(d)],
                         ["Jane Doe", "Masters", "Degree", "BSc Computing", "Experience", "Summary"])

    def test_lines_reversed_after_a_table_land_in_the_order_given(self):
        d = docx.Document()
        d.add_table(1, 1).cell(0, 0).text = "Jane Doe"
        for text in ("Summary", "Experience", "Education"):
            d.add_paragraph(text)
        view = lines(d)
        editor.apply(d, "\n".join([view[0], *reversed(view[1:])]))
        self.assertEqual([p.text for p in d.paragraphs], ["Education", "Experience", "Summary"])

    def test_a_line_moved_between_two_tables_never_lands_past_the_second(self):
        d = docx.Document()
        for cell, after in (("First", ["Gone"]), ("Second", ["Summary", "Experience", "Education"])):
            d.add_table(1, 1).cell(0, 0).text = cell
            for text in after:
                d.add_paragraph(text)
        first, _, second, summary, experience, education = lines(d)
        with self.assertRaises(editor.EditError):
            editor.apply(d, "\n".join([first, experience, summary, second, education]))

    def test_new_line_after_a_trailing_table_goes_below_the_table(self):
        d = docx.Document()
        d.add_paragraph("Education")
        table = d.add_table(1, 2)
        table.cell(0, 0).text = "Degree"
        table.cell(0, 1).text = "BSc Computing"
        editor.apply(d, "\n".join(lines(d) + ["new like p1: Publications"]))
        self.assertEqual([p.text for p in d.paragraphs], ["Education", "Publications"])
        self.assertIs(d.paragraphs[1]._p.getprevious(), table._tbl)


if __name__ == "__main__":
    unittest.main()
