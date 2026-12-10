"""Edit a candidate's own Word résumé without touching its formatting (JOB-170).

The uploaded file is the base and is never edited. `open` writes a text view of
it, one numbered line per paragraph. The résumé agent edits that text. `build`
writes the changed lines back into a copy of the base and renders a PDF, so a
paragraph the agent leaves alone keeps its exact original XML.

  open  <upload.pdf|upload.docx>   -> base.docx, resume.txt (PDFs are converted)
  build                            -> build/resume.docx, build/resume.pdf

Exit 1 means resume.txt needs fixing, exit 3 that this upload cannot be edited;
stderr says why in words the agent or the candidate can act on.
"""

import copy
import itertools
import pathlib
import re
import subprocess
import sys
import tempfile
import zipfile
import zlib
from bisect import bisect_left
from urllib.parse import urlsplit

import docx
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree

import jobocate_pdf

BASE = pathlib.Path("base.docx")
TEXT = pathlib.Path("resume.txt")
OUT = pathlib.Path("build")


HEADER = """\
# One line per paragraph of the résumé. Formatting is kept automatically.
"""

MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"
MC_ALTERNATE, MC_CHOICE, MC_FALLBACK = MC + "AlternateContent", MC + "Choice", MC + "Fallback"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
# Limits on an uploaded Word package, checked before python-docx reads it.
MAX_ENTRIES = 2000
MAX_XML = 30 * 1024 * 1024
MAX_TOTAL = 100 * 1024 * 1024
UNSAFE = "This Word file can't be opened safely. Save it again as a .docx and upload it, or pick a template."
# Words that mark a DTD, an outside file or a macro; checked in each encoding a part might use.
MARKUP_REFUSED = ("<!DOCTYPE", "<!ENTITY", "altChunk", "aFChunk", "macroEnabled")
ENCODINGS = ("utf-8", "utf-16-le", "utf-16-be", "utf-32-le", "utf-32-be")
CONTENT_TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
# Macro and ActiveX parts are recognised by their declared type, whatever the part is called.
VBA_OR_ACTIVEX = re.compile(r"vba|activex", re.IGNORECASE)
REL_TYPE_VBA = re.compile(r"Type\s*=\s*[\"'][^\"']*(?:vba|activex)", re.IGNORECASE)
# A throwaway LibreOffice profile that never runs macros or refreshes links.
LOCKED_PROFILE = """\
<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse" oor:finalized="true"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse" oor:finalized="true"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse" oor:finalized="true"><value>0</value></prop></item>
</oor:items>
"""
# Differences that do not change how text looks; they would only split a line into noise.
INVISIBLE = {qn(f"w:{n}") for n in ("lang", "noProof", "spacing", "w", "kern", "webHidden", "rtl", "bCs", "iCs", "szCs")}
IGNORED = {qn(f"w:{n}") for n in ("rPr", "lastRenderedPageBreak", "softHyphen")}
BOXES = {qn("w:body"): "body", qn("w:tc"): "table cell", qn("w:txbxContent"): "text box", qn("w:hdr"): "page header", qn("w:ftr"): "page footer"}
TOKEN = re.compile(r"\[\[(\d+|tab|br|obj\d+(?::[^\]]*)?)\]\]")
LINE = re.compile(r"^(new like )?p(\d+)(?: \(([^)]*)\))?:(?: (.*))?$")
# A literal "[[" in the candidate's words is shown as "[" + zero-width space + "[".
ESCAPE_BRACKET = re.compile(r"\[(?=\[)")
UNESCAPE_BRACKET = re.compile("\\[\u200b")
ILLEGAL_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


class EditError(Exception):
    """A problem in resume.txt, worded for the agent that has to fix it."""


# ------------------------------------------------------------ reading a paragraph


def own(p, tag):
    """Descendants of p with this tag that belong to p, not to a text box inside it."""
    return [e for e in p.iter(tag) if next(a for a in e.iterancestors(qn("w:p"))) is p]


def look(run):
    """What makes two runs look different, as a comparable value."""
    rpr = run.find(qn("w:rPr"))
    if rpr is None:
        return ()
    return tuple(sorted(etree.tostring(c, method="c14n") for c in rpr if c.tag not in INVISIBLE))


class Segment:
    """Neighbouring runs that look the same: the unit the agent sees as [[n]]."""

    def __init__(self, wrapper, style):
        self.wrapper, self.style, self.runs, self.text = wrapper, style, [], ""


class Obj:
    """A picture, field or symbol. It can be kept in place but not edited."""

    def __init__(self, nodes, label):
        self.nodes, self.label = nodes, label


def run_text(run):
    """The run as markup, or None when it holds something that is not text."""
    out = []
    for c in run:
        if c.tag in IGNORED:
            continue
        if c.tag == qn("w:t"):
            text = ESCAPE_BRACKET.sub("[\u200b", c.text or "").replace("\t", "[[tab]]")
            out.append(re.sub(r"[\n\r\v\f\x1c-\x1f\x85\u2028\u2029]", " ", text))
        elif c.tag == qn("w:tab"):
            out.append("[[tab]]")
        elif c.tag in (qn("w:br"), qn("w:cr")) and c.get(qn("w:type")) in (None, "textWrapping"):
            out.append("[[br]]")
        elif c.tag == qn("w:noBreakHyphen"):
            out.append("-")
        else:
            return None
    return "".join(out)


def decorated(style):
    """Underline, strike, highlight or shading: a blank run must not take these on from its neighbour."""
    marks = b"".join(style)
    return any(m in marks for m in (b"<w:u ", b"<w:strike ", b"<w:dstrike ", b"<w:highlight ", b"<w:shd "))


def parts_of(p):
    """The paragraph as an ordered list of Segment and Obj."""
    parts, field, depth = [], [], 0
    for run in own(p, qn("w:r")):
        if any(a.tag == qn("w:del") for a in run.iterancestors()):
            continue
        marks = [c.get(qn("w:fldCharType")) for c in run.findall(qn("w:fldChar"))]
        if depth or "begin" in marks:
            # Keep a whole field (begin ... end) together as one object.
            field.append(run)
            depth += marks.count("begin") - marks.count("end")
            if depth <= 0:
                label = "".join(t.text or "" for r in field for t in r.findall(qn("w:t")))
                parts.append(Obj(field, label))
                field, depth = [], 0
            continue
        text = run_text(run)
        if text is None:
            parts.append(Obj([run], ""))
            continue
        if not text:
            continue
        wrapper = run.getparent() if run.getparent() is not p else None
        last = parts[-1] if parts else None
        style = look(run)
        if not (isinstance(last, Segment) and last.wrapper is wrapper and last.style == style):
            # Spaces and tabs have no look of their own, so they join their neighbour.
            blank = not TOKEN.sub("", text).strip()
            if not (blank and isinstance(last, Segment) and last.wrapper is wrapper and not decorated(style) and not decorated(last.style)):
                last = Segment(wrapper, style)
                parts.append(last)
        last.runs.append(run)
        last.text += text
    if field:
        parts.append(Obj(field, ""))
    return parts


def markup(parts):
    segments = [s for s in parts if isinstance(s, Segment)]
    out, n, k = [], 0, 0
    for part in parts:
        if isinstance(part, Segment):
            n += 1
            out.append((f"[[{n}]]" if len(segments) > 1 else "") + part.text)
        else:
            k += 1
            label = re.sub(r"[\[\]\s]+", " ", part.label).strip()
            out.append(f"[[obj{k}:{label}]]" if label else f"[[obj{k}]]")
    return "".join(out).strip()


def has_words(parts):
    return any(isinstance(s, Segment) and TOKEN.sub("", s.text).strip() for s in parts)


# ------------------------------------------------------------- reading a document


def roots(document):
    yield document.element.body
    seen = set()
    for section in document.sections:
        for part in (section.header, section.first_page_header, section.even_page_header,
                     section.footer, section.first_page_footer, section.even_page_footer):
            if not part.is_linked_to_previous and part._element not in seen:
                seen.add(part._element)
                yield part._element


def paragraphs(document):
    """Every paragraph with words, in reading order. The index + 1 is its number."""
    found = []
    for root in roots(document):
        for p in root.iter(qn("w:p")):
            if any(a.tag == MC_FALLBACK for a in p.iterancestors()):
                continue
            parts = parts_of(p)
            if has_words(parts):
                found.append((p, parts))
    return found


def box(p):
    return next(a for a in p.iterancestors() if a.tag in BOXES)


def label(document, p):
    """A hint for the agent: where the line sits and whether it is a bullet."""
    notes = []
    where = BOXES[box(p).tag]
    if where != "body":
        notes.append(where)
    ppr = p.find(qn("w:pPr"))
    style = document.styles.element.get_by_id(ppr.style) if ppr is not None and ppr.style else None
    if style is not None and style.name_val and style.name_val.lower().startswith(("heading", "title")):
        notes.append("heading")
    chain, seen = [ppr], set()
    while style is not None and style.get(qn("w:styleId")) not in seen:
        seen.add(style.get(qn("w:styleId")))
        chain.append(style.find(qn("w:pPr")))
        based = style.find(qn("w:basedOn"))
        style = document.styles.element.get_by_id(based.get(qn("w:val"))) if based is not None else None
    for props in chain:
        num = props.find(qn("w:numPr")) if props is not None else None
        if num is not None:
            num_id = num.find(qn("w:numId"))
            if num_id is not None and num_id.get(qn("w:val")) != "0":
                notes.append("bullet")
            break
    return f" ({', '.join(notes)})" if notes else ""


def view(document):
    lines = [f"p{i}{label(document, p)}: {markup(parts)}" for i, (p, parts) in enumerate(paragraphs(document), 1)]
    return HEADER + "\n".join(lines) + "\n"


# -------------------------------------------------------------------- applying edits


def make_run(template, text):
    run = OxmlElement("w:r")
    rpr = template.find(qn("w:rPr"))
    if rpr is not None:
        run.append(copy.deepcopy(rpr))
    at = 0
    for m in list(TOKEN.finditer(text)) + [None]:
        piece = ILLEGAL_XML.sub("", UNESCAPE_BRACKET.sub("[", text[at : m.start() if m else len(text)]))
        if piece:
            t = OxmlElement("w:t")
            t.text = piece
            t.set(XML_SPACE, "preserve")
            run.append(t)
        if m:
            run.append(OxmlElement(f"w:{m.group(1)}"))
            at = m.end()
    return run


def pieces(name, text, parts):
    """The edited line as [(Segment, text) | Obj], checked against the original."""
    segments = [s for s in parts if isinstance(s, Segment)]
    objects = [o for o in parts if isinstance(o, Obj)]
    out, current, buffer, used, at = [], segments[0], "", [], 0

    def flush():
        nonlocal buffer
        if buffer:
            out.append((current, buffer))
        buffer = ""

    for m in TOKEN.finditer(text):
        buffer += text[at : m.start()]
        at = m.end()
        key = m.group(1)
        if key in ("tab", "br"):
            buffer += m.group(0)
        elif key.startswith("obj"):
            flush()
            n = int(re.match(r"obj(\d+)", key).group(1))
            if not 1 <= n <= len(objects) or n in used:
                raise EditError(f"{name}: [[obj{n}]] is not an object of this line, or is used twice.")
            used.append(n)
            out.append(objects[n - 1])
        else:
            flush()
            if not 1 <= int(key) <= len(segments):
                raise EditError(f"{name}: [[{key}]] does not exist. This line has styles 1 to {len(segments)}.")
            current = segments[int(key) - 1]
    buffer += text[at:]
    flush()
    if len(used) != len(objects):
        raise EditError(f"{name}: keep every [[obj...]] marker. It stands for a picture, icon or link in the résumé.")
    return out


def write(p, parts, content):
    """Replace the paragraph's words. Pictures, links and paragraph settings stay."""
    old = [r for part in parts for r in (part.runs if isinstance(part, Segment) else part.nodes)]
    homes = [r.getparent() for r in old]

    def top(node):
        while node.getparent() is not p:
            node = node.getparent()
        return node

    def wrapper_in(node):
        """The child of p that holds node, or None once node is outside p."""
        while node is not None and node.getparent() is not p:
            node = node.getparent()
        return node

    # lxml makes element objects on demand: hold the wrappers, or their id() could change below.
    tops = [top(r) for r in old]
    # A wrapper holding two objects is split, so text between them can keep its place.
    holders = {}
    for item in content:
        if isinstance(item, Obj):
            for key in {id(top(n)) for n in item.nodes}:
                holders[key] = holders.get(key, 0) + 1

    marker = OxmlElement("w:r")
    top(old[0]).addprevious(marker)
    for item in content:
        if isinstance(item, Obj):
            for node in item.nodes:
                wrapper = top(node)
                marker.addprevious(wrapper if holders[id(wrapper)] == 1 else node)
            continue
        segment, text = item
        run = make_run(segment.runs[0], text)
        if segment.wrapper is not None and segment.wrapper.tag == qn("w:hyperlink"):
            link = OxmlElement("w:hyperlink")
            for key, value in segment.wrapper.attrib.items():
                link.set(key, value)
            link.append(run)
            run = link
        marker.addprevious(run)
    kept = {id(n) for item in content if isinstance(item, Obj) for n in item.nodes}
    for run in old:
        if id(run) not in kept:
            run.getparent().remove(run)
    p.remove(marker)
    # An emptied wrapper goes whole, so no content control is left without its content.
    for home in homes:
        wrapper = wrapper_in(home)
        if wrapper is not None and not own_runs(wrapper):
            p.remove(wrapper)


def own_runs(node):
    return list(node.iter(qn("w:r")))


def clone(p, parts):
    """An empty copy of the paragraph's formatting, with no pictures or section breaks."""
    new = OxmlElement("w:p")
    ppr = p.find(qn("w:pPr"))
    if ppr is not None:
        ppr = copy.deepcopy(ppr)
        for tag in ("w:sectPr", "w:pageBreakBefore"):
            for e in ppr.findall(qn(tag)):
                ppr.remove(e)
        new.append(ppr)
    return new


def is_blank(e):
    return e is not None and e.tag == qn("w:p") and not own(e, qn("w:r")) and e.find(f"{qn('w:pPr')}/{qn('w:sectPr')}") is None


def delete(p, parts):
    holds = [o for o in parts if isinstance(o, Obj) and all(n.find(qn("w:fldChar")) is None for n in o.nodes)]
    section = p.find(f"{qn('w:pPr')}/{qn('w:sectPr')}") is not None
    parent = p.getparent()
    if holds or section or len(parent.findall(qn("w:p"))) == 1:
        # The paragraph anchors a picture or is structurally required: clear its words only.
        write(p, parts, holds)
        return
    if is_blank(p.getprevious()) and is_blank(p.getnext()):
        parent.remove(p.getnext())
    parent.remove(p)


def in_place(ids):
    """The longest run of lines still in their original order; only the others move."""
    tails, at, back = [], [], {}
    for i, n in enumerate(ids):
        k = bisect_left(tails, n)
        if k == len(tails):
            tails.append(n)
            at.append(i)
        else:
            tails[k], at[k] = n, i
        back[i] = at[k - 1] if k else None
    keep, i = set(), at[-1] if at else None
    while i is not None:
        keep.add(ids[i])
        i = back[i]
    return keep


def parse(text, count):
    edits = []
    for number, raw in enumerate(text.splitlines(), 1):
        if not raw.strip() or raw.startswith("#"):
            continue
        m = LINE.match(raw.rstrip())
        if not m:
            raise EditError(f'Line {number} must start with "pN: " or "new like pN: ". Found: {raw[:60]!r}')
        n, words = int(m.group(2)), (m.group(4) or "").strip()
        if not 1 <= n <= count:
            raise EditError(f"Line {number}: p{n} does not exist. The résumé has p1 to p{count}.")
        if not TOKEN.sub("", words).strip():
            raise EditError(f"Line {number}: the line is empty. Delete the whole line to remove that paragraph.")
        edits.append((bool(m.group(1)), n, words, m.group(3)))
    ids = [n for new, n, *_ in edits if not new]
    repeated = sorted({n for n in ids if ids.count(n) > 1})
    if repeated:
        raise EditError(f'p{repeated[0]} appears more than once. Use "new like p{repeated[0]}: " to add a line.')
    if not ids:
        raise EditError("Every original line was removed. Edit the existing lines instead.")
    return edits


def apply(document, text):
    """Write the edited view into the document. Returns what changed."""
    source = paragraphs(document)
    edits = parse(text, len(source))
    for new, n, _, hint in edits:
        if not new and hint is not None:
            expected = label(document, source[n - 1][0])[2:-1]
            if hint != expected:
                was = f'"({expected})"' if expected else "no note"
                raise EditError(f'p{n}: "({hint})" was {was}. The note in brackets only describes the line. '
                                "Changing it does not change the layout, which stays as the candidate made it. Put it back.")
    ids = [n for new, n, *_ in edits if not new]
    steady = in_place(ids)
    still = [source[n - 1][0] for n in steady]
    before = {n: markup(source[n - 1][1]) for n in range(1, len(source) + 1)}
    changed, added, cursor, waiting, last = [], 0, None, [], {}

    for new, n, words, _ in edits:
        p, parts = source[n - 1]
        where = box(p)
        if new:
            if any(isinstance(o, Obj) for o in parts):
                parts = [s for s in parts if isinstance(s, Segment)]
            content = pieces(f"new like p{n}", words, parts)
            fresh = clone(p, parts)
            for segment, value in content:
                fresh.append(make_run(segment.runs[0], value))
            added += 1
            if cursor is not None and box(cursor) is where:
                cursor.addnext(fresh)
                cursor = fresh
            else:
                waiting.append((where, p, fresh))
            continue
        if n not in steady:
            if cursor is not None and box(cursor) is where:
                cursor.addnext(p)
            else:
                # The line above is in another box, so it goes ahead of the next line here that stays put.
                below = (source[m - 1][0] for m in ids[ids.index(n) + 1 :])
                here = itertools.takewhile(lambda q: box(q) is where, below)
                anchor = next((q for q in here if q in still), None)
                if anchor is None:
                    raise EditError(f"p{n} cannot be moved out of its {BOXES[where.tag]}. Put it back in order.")
                anchor.addprevious(p)
        for w_box, _, fresh in waiting:
            if w_box is where:
                p.addprevious(fresh)
        waiting = [w for w in waiting if w[0] is not where]
        cursor = p
        # A table counts as one line of the box around it, so a line added at the end goes below it.
        for outer in [a for a in p.iterancestors() if a.tag in BOXES]:
            inner = p
            while inner.getparent() is not outer:
                inner = inner.getparent()
            last[id(outer)] = (outer, inner)
        if words != before[n]:
            # The view trims a line; spaces typed to position it still count.
            lead = "" if before[n].startswith("[[") else re.match(r"\s*", parts[0].text).group()
            changed.append((n, p, parts, pieces(f"p{n}", lead + words, parts)))

    # New lines with no original line of their box after them go after the last one, or beside their model.
    anchors = {}
    for where, model, fresh in waiting:
        if id(where) not in anchors:
            anchors[id(where)] = last[id(where)][1] if id(where) in last else None
        if anchors[id(where)] is None:
            model.addprevious(fresh)
        else:
            anchors[id(where)].addnext(fresh)
        anchors[id(where)] = fresh

    # Formatting is copied from the original runs above, so originals are rewritten last.
    for _, p, parts, content in changed:
        write(p, parts, content)
    removed = [n for n in before if n not in set(ids)]
    for n in removed:
        delete(*source[n - 1])
    return [n for n, *_ in changed], added, {n: before[n] for n in removed}


# ------------------------------------------------------------------------- commands


def web_link(target):
    """A hyperlink the candidate meant: web, mail or phone, or a scheme-less address."""
    text = re.sub(r"[\x00-\x20\x7f]", "", target)
    if text.startswith(("\\\\", "//")):
        return False
    return urlsplit(text).scheme.lower() in ("", "http", "https", "mailto", "tel")


def cut_external_links(document):
    """Nothing in an uploaded file may make the renderer fetch a remote address or open a file."""
    package = document.part.package
    rels = list(package.rels.values()) + [rel for part in package.iter_parts() for rel in part.rels.values()]
    for rel in rels:
        if rel.is_external and not (rel.reltype == RELATIONSHIP_TYPE.HYPERLINK and web_link(rel.target_ref)):
            rel._target = "about:blank"


def render(path):
    """DOCX to PDF, in a throwaway profile so parallel renders cannot collide."""
    with tempfile.TemporaryDirectory() as tmp:
        pathlib.Path(tmp, "user").mkdir()
        pathlib.Path(tmp, "user", "registrymodifications.xcu").write_text(LOCKED_PROFILE, encoding="utf-8")
        result = subprocess.run(
            ["soffice", f"-env:UserInstallation=file://{tmp}", "--headless", "--norestore",
             "--convert-to", "pdf:writer_pdf_Export", "--outdir", str(path.parent), str(path)],
            capture_output=True, text=True, timeout=120,
        )
    pdf = path.with_suffix(".pdf")
    if not pdf.exists():
        raise RuntimeError(f"The résumé could not be rendered: {(result.stderr or result.stdout)[-500:]}")


def pinned(document):
    """Text boxes fixed to a spot on the page, which do not move when the text around them does."""
    for anchor in document.element.body.iter(qn("wp:anchor")):
        place = anchor.find(qn("wp:positionV"))
        offset = place.find(qn("wp:posOffset")) if place is not None else None
        words = "".join("".join(t.text or "" for t in anchor.iter(qn("w:t"))).split())
        inside = any(a.tag in (MC_FALLBACK, qn("w:tbl"), qn("w:txbxContent")) for a in anchor.iterancestors())
        if words and offset is not None and not inside and place.get("relativeFrom") not in ("paragraph", "line"):
            yield anchor, place, offset, words


def printed(path):
    """Every printed line of the document as (page, height on the page, words without spaces)."""
    pdf = path.with_suffix(".pdf")
    try:
        render(path)
        pages = jobocate_pdf.read(str(pdf))
        return [(r.page, -r.y, "".join("".join(c.words for c in r.cells).split()))
                for n, page in enumerate(pages) for r in jobocate_pdf.rows_of(page.glyphs, n)]
    finally:
        pdf.unlink(missing_ok=True)


def unpin(path):
    """Tie page-fixed section headings to the text they head, so they follow it when it moves.

    Positions are measured from real renders. If anything goes wrong, or the page
    would not look the same afterwards, the document is left as it was.
    """
    original = path.read_bytes()
    try:
        tie_pinned(path)
    except (jobocate_pdf.Unsupported, StopIteration, AttributeError, ValueError, RuntimeError, TypeError):
        path.write_bytes(original)


def tie_pinned(path):
    original = path.read_bytes()
    document = docx.Document(str(path))
    boxes = list(pinned(document))
    if not boxes:
        return
    before = printed(path)
    spots, at = [], 0
    for block in document.element.body.iterchildren(qn("w:p"), qn("w:tbl")):
        p = block if block.tag == qn("w:p") else next(block.iter(qn("w:p")))
        words = "".join(TOKEN.sub("", "".join(s.text for s in parts_of(p) if isinstance(s, Segment))).split())[:20]
        hit = next((i for i in range(at, len(before)) if words and words in before[i][2]), None)
        if hit is not None:
            spots.append((before[hit][:2], block))
            at = hit
    wanted = []
    for anchor, place, offset, words in boxes:
        pinned_at = [line[:2] for line in before if line[2] == words]
        used = [w[0] for w in wanted]
        spot = next((s for s in pinned_at if s not in used), None)
        below = next((p for where, p in spots if spot and where[0] == spot[0] and where[1] > spot[1]), None)
        if below is None:
            return
        wanted.append((spot, place, offset, words))
        spacer = below.getprevious()
        if spacer is not None and spacer.tag == qn("w:p") and (below.tag == qn("w:tbl") or not has_words(parts_of(spacer))):
            home = spacer
        elif below.tag == qn("w:p"):
            home = below
        else:
            return
        holder = anchor.getparent()
        while holder.getparent().tag != qn("w:r"):
            holder = holder.getparent()
        run = OxmlElement("w:r")
        run.append(holder)
        ppr = home.find(qn("w:pPr"))
        home.insert(0 if ppr is None else 1, run)
        place.set("relativeFrom", "paragraph")
        offset.text = "0"
    try:
        document.save(str(path))
        for _ in range(3):
            after, settled = printed(path), True
            for spot, _, offset, words in wanted:
                landed = min((line[:2] for line in after if line[2] == words and line[0] == spot[0]), key=lambda s: abs(s[1] - spot[1]))
                if abs(spot[1] - landed[1]) > 1:
                    settled = False
                    offset.text = str(int(offset.text) + round((spot[1] - landed[1]) * 12700))
            if settled:
                break
            document.save(str(path))
        if not settled or len(after) != len(before) or any(
                a[0] != b[0] or a[2] != b[2] or abs(a[1] - b[1]) > 2 for a, b in zip(after, before)):
            raise ValueError("the page would not look the same")
    except ValueError:
        path.write_bytes(original)


def read_part(package, info, cap):
    """The part's bytes. Read the bytes, not the declared size, so a lying zip directory cannot exhaust memory."""
    data, size = bytearray(), 0
    with package.open(info) as part:
        for block in iter(lambda: part.read(1 << 20), b""):
            size += len(block)
            if size > cap:
                raise ValueError("too big")
            data += block
    return bytes(data), size


def content_types(package):
    """The declared content type of each part, by part name (lower case) or by extension."""
    data, _ = read_part(package, package.getinfo("[Content_Types].xml"), MAX_XML)
    root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))
    declared = {}
    for item in root.iterchildren(CONTENT_TYPES + "Default", CONTENT_TYPES + "Override"):
        if item.tag == CONTENT_TYPES + "Default":
            declared["." + item.get("Extension", "").lower()] = item.get("ContentType", "")
        else:
            declared[item.get("PartName", "").lstrip("/").lower()] = item.get("ContentType", "")
    return declared


def decoded(data):
    """The bytes read in each encoding a parser might accept."""
    return [data.decode(enc, errors="ignore") for enc in ENCODINGS]


def looks_like_xml(data):
    """Ignoring byte order marks, white space and the zero bytes of wide encodings, XML starts with "<"."""
    return data.lstrip(b"\xef\xbb\xbf\xff\xfe\x00 \t\r\n").startswith(b"<")


def vet(path):
    """Refuse a Word package that is oversized, encrypted, macro-enabled or carries markup that can pull in outside data."""
    try:
        with zipfile.ZipFile(path) as package:
            infos = package.infolist()
            if len(infos) > MAX_ENTRIES or sum(i.file_size for i in infos) > MAX_TOTAL:
                raise ValueError("too big")
            declared = content_types(package)
            total = 0
            for info in infos:
                name = info.filename.lower()
                ctype = declared.get(name.lstrip("/")) or declared.get("." + name.rpartition(".")[2], "")
                if info.flag_bits & 0x1 or name.endswith("vbaproject.bin") or VBA_OR_ACTIVEX.search(ctype):
                    raise ValueError("encrypted or macro")
                named = name.endswith((".xml", ".rels")) or ctype.lower().endswith(("+xml", "/xml"))
                data, size = read_part(package, info, MAX_XML if named else MAX_TOTAL)
                total += size
                if total > MAX_TOTAL:
                    raise ValueError("too big")
                markup = named or looks_like_xml(data)
                if markup and size > MAX_XML:
                    raise ValueError("too big")
                if markup and any(word.encode(enc) in data for word in MARKUP_REFUSED for enc in ENCODINGS):
                    raise ValueError("markup")
                if name.endswith(".rels") and any(REL_TYPE_VBA.search(text) for text in decoded(data)):
                    raise ValueError("macro relationship")
    except (zipfile.BadZipFile, ValueError, RuntimeError, NotImplementedError, zlib.error, EOFError,
            KeyError, etree.LxmlError):
        raise jobocate_pdf.Unsupported(UNSAFE) from None


def word(path):
    """python-docx's view of an uploaded Word file; a broken or unsafe package is refused, not crashed on."""
    vet(path)
    try:
        return docx.Document(str(path))
    except Exception:
        raise jobocate_pdf.Unsupported(UNSAFE) from None


def drop_fallbacks(document):
    """Each text box is stored twice; keep the Word copy only, so an edit cannot leave the old words behind."""
    for root in roots(document):
        for block in list(root.iter(MC_ALTERNATE)):
            choice, fallback = block.find(MC_CHOICE), block.find(MC_FALLBACK)
            if choice is not None and fallback is not None and choice.find(f".//{qn('w:txbxContent')}") is not None:
                block.remove(fallback)


def open_upload(upload):
    if upload.suffix.lower() == ".pdf":
        jobocate_pdf.convert(str(upload), str(BASE))
        document = docx.Document(str(BASE))
    else:
        document = word(upload)
    drop_fallbacks(document)
    cut_external_links(document)
    document.save(str(BASE))
    unpin(BASE)
    text = view(docx.Document(str(BASE)))
    if text == HEADER + "\n":
        raise jobocate_pdf.Unsupported("This résumé has no editable text. Upload a text-based PDF or Word file.")
    TEXT.write_text(text, encoding="utf-8")


def build():
    OUT.mkdir(exist_ok=True)
    for stale in ("resume.docx", "resume.pdf"):
        (OUT / stale).unlink(missing_ok=True)
    document = docx.Document(str(BASE))
    changed, added, removed = apply(document, TEXT.read_text(encoding="utf-8"))
    document.save(str(OUT / "resume.docx"))
    render(OUT / "resume.docx")
    print(f"Built. {len(changed)} lines changed, {added} added, {len(removed)} removed.")
    for n, words in removed.items():
        print(f"Removed p{n}: {TOKEN.sub(' ', words).strip()[:80]}")


def main(argv):
    try:
        if len(argv) == 2 and argv[0] == "open":
            open_upload(pathlib.Path(argv[1]))
        elif argv == ["build"]:
            build()
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except jobocate_pdf.Unsupported as error:
        print(error, file=sys.stderr)
        return 3
    except EditError as error:
        print(f"ERROR in resume.txt: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
