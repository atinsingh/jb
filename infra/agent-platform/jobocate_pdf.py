"""Turn a résumé PDF into an editable Word file that looks the same (JOB-170).

A PDF only stores glyph positions. This rebuilds the paragraphs a résumé is
made of: wrapped text, bullets, right-aligned dates, rules under headings,
shaded bars, ruled tables, links and pictures, with the original fonts, sizes
and spacing.

shortcut: one text column; side-by-side columns raise Unsupported, build a
two-cell table per column when those résumés matter. Merged table cells are
written as separate cells.
"""

import functools
import io
import re
import statistics
import subprocess
from dataclasses import dataclass, field, replace

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Pt, RGBColor
from pdfminer.high_level import extract_pages
from pdfminer.layout import LTChar, LTContainer, LTCurve, LTImage, LTLine, LTRect
from pdfminer.pdfpage import PDFPage
from pdfminer.pdftypes import resolve1

MAX_PAGES = 10
BULLETS = set("•◦▪●○■□–-*➢►▶❖✓✔·∙‣⁃➤❯")
# Also used inside ordinary text, so they only count as a bullet with a clear gap after them.
WEAK_BULLETS = set("–-*·∙")
# Families Word has even where this image only has a stand-in.
WORD_FONTS = {"Verdana", "Georgia", "Garamond", "Tahoma", "Trebuchet MS", "Segoe UI", "Century Gothic", "Book Antiqua", "Palatino Linotype", "Aptos"}
LIGATURES = {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", " ": " ", "­": "-"}


# lxml refuses these in text and attributes; a broken font map or link can still produce them.
XML_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


class Unsupported(Exception):
    """This PDF cannot be converted faithfully. The message is for the candidate."""


# ---------------------------------------------------------------------------- fonts


@functools.lru_cache(None)
def installed(family):
    names = subprocess.run(["fc-match", "-f", "%{family}", family], capture_output=True, text=True).stdout
    return family.lower() in (name.strip().lower() for name in names.split(","))


@functools.lru_cache(None)
def font_of(raw):
    """(Word family, bold, italic, small caps) for a PDF font name."""
    name = re.sub(r"^[A-Z]{6}\+", "", raw)
    bold = bool(re.search(r"bold|black|heavy|semibold|demi|cmbx|sfbx|cmb\d|-bd|medi$", name, re.I))
    italic = bool(re.search(r"ital|obli|cmti|cmsl|cmmi|sfti|sfsl|cmbxti", name, re.I))
    caps = bool(re.search(r"cmcsc|sfcc|smallcaps|-sc\b|caps\d", name, re.I))
    if re.match(r"(CM|SF|LM|EC)(R|BX|B|TI|SL|CSC|CC|SY|MI|RM|Roman|SS|TT)", name):
        family = "Latin Modern Sans" if re.match(r"(CMSS|SFSS|LMSans)", name) else "Latin Modern Roman"
        return family, bold, italic, caps
    known = [("timesnewroman|^times|nimbusrom|termes|liberationserif", "Times New Roman"), ("arial|liberationsans|arimo", "Arial"),
             ("helvetica|nimbussan|heros", "Arial"), ("calibri|carlito", "Calibri"), ("cambria|caladea", "Cambria")]
    flat = re.sub(r"[^a-z]", "", name.lower())
    for pattern, family in known:
        if re.search(pattern, flat):
            return family, bold, italic, caps
    family = re.split(r"[-,]", name)[0]
    family = re.sub(r"(PS)?MT$|(Regular|Bold|Italic|Light|Medium|Roman)+$", "", family)
    family = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", family).strip()
    if family not in WORD_FONTS and (not family or not installed(family)):
        serif = re.search(r"serif|garamond|georgia|palatino|book|charter|minion|roman", flat) and "sans" not in flat
        family = "Times New Roman" if serif else "Arial"
    return family, bold, italic, caps


def rgb(color):
    """A PDF colour as RRGGBB, or None for black and anything that is not a plain colour."""
    try:
        values = [float(v) for v in (color if isinstance(color, (tuple, list)) else [color])]
    except (TypeError, ValueError):
        return None
    if len(values) == 1:
        values *= 3
    elif len(values) == 4:
        c, m, y, k = values
        values = [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]
    if len(values) != 3 or any(v < 0 or v > 1 for v in values):
        return None
    return "".join(f"{round(v * 255):02X}" for v in values)


# ------------------------------------------------------------------- reading the page


@dataclass
class Glyph:
    text: str
    x0: float
    x1: float
    y: float
    size: float
    font: tuple
    color: str
    underline: bool = False
    link: str = None

    @property
    def style(self):
        return self.font, round(self.size * 2) / 2, self.color, self.underline, self.link


@dataclass
class Cell:
    """Text with no wide gap in it."""

    glyphs: list
    text: list = field(default_factory=list)  # [(string, Glyph)]

    @property
    def x0(self):
        return self.glyphs[0].x0

    @property
    def x1(self):
        return self.glyphs[-1].x1

    @property
    def words(self):
        return "".join(t for t, _ in self.text)


@dataclass
class Row:
    page: int
    y: float
    size: float
    cells: list
    bullet: Glyph = None

    @property
    def x0(self):
        return self.cells[0].x0

    @property
    def x1(self):
        return self.cells[-1].x1


@dataclass
class Page:
    width: float
    height: float
    glyphs: list
    rules: list
    uprights: list
    fills: list
    images: list


def flatten(node):
    for item in node:
        if isinstance(item, LTContainer) and not isinstance(item, LTChar):
            yield from flatten(item)
        else:
            yield item


def box_of(rect):
    values = [resolve1(v) for v in rect] if isinstance(rect, list) else []
    if len(values) != 4 or not all(isinstance(v, (int, float)) for v in values):
        return None
    x0, y0, x1, y1 = values
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def links_of(path):
    found = []
    with open(path, "rb") as f:
        for page in PDFPage.get_pages(f, maxpages=MAX_PAGES):
            links = []
            annots = resolve1(page.annots)
            for ref in annots if isinstance(annots, list) else []:
                note = resolve1(ref)
                if not isinstance(note, dict):
                    continue
                action = resolve1(note.get("A"))
                uri = resolve1(action.get("URI")) if isinstance(action, dict) else None
                uri = uri.decode("utf-8", "ignore") if isinstance(uri, bytes) else uri
                uri = XML_ILLEGAL.sub("", uri) if isinstance(uri, str) else uri
                box = box_of(resolve1(note.get("Rect")))
                if isinstance(uri, str) and box and re.match(r"(https?://|mailto:|tel:)", uri, re.I):
                    links.append((*box, uri))
            found.append(links)
    return found


def is_box(curve):
    """A path drawn with line segments that is really a rectangle: all four corners are points, and every point is on its border."""
    tol = 0.5
    pts = [(x, y) for x, y in curve.pts]
    corners = all(any(abs(x - cx) <= tol and abs(y - cy) <= tol for x, y in pts)
                  for cx in (curve.x0, curve.x1) for cy in (curve.y0, curve.y1))
    return corners and all(min(abs(x - curve.x0), abs(x - curve.x1), abs(y - curve.y0), abs(y - curve.y1)) <= tol for x, y in pts)


def read(path):
    pages = []
    links = links_of(path)
    lost = 0
    for number, layout in enumerate(extract_pages(path, laparams=None, maxpages=MAX_PAGES + 1)):
        if number == MAX_PAGES:
            raise Unsupported(f"This PDF has more than {MAX_PAGES} pages. Upload a shorter résumé.")
        page = Page(layout.width, layout.height, [], [], [], [], [])
        for item in flatten(layout):
            if isinstance(item, LTChar):
                if item.size <= 0:
                    continue
                text = XML_ILLEGAL.sub("", LIGATURES.get(item.get_text(), item.get_text()))
                if not text:
                    continue
                private = len(text) == 1 and 0xE000 <= ord(text) <= 0xF8FF
                if not item.upright or text.startswith("(cid:") or (private and text not in ""):
                    lost += bool(text.strip())
                    continue
                if private:
                    text = "•"
                color = rgb(item.graphicstate.ncolor)
                if color == "FFFFFF" and item.size < 3:
                    continue
                page.glyphs.append(Glyph(text, item.x0, item.x1, item.matrix[5], item.size, font_of(item.fontname), color or "000000"))
            elif isinstance(item, LTImage):
                page.images.append((item.x0, item.y0, item.x1, item.y1))
            elif isinstance(item, (LTLine, LTRect, LTCurve)):
                filled = getattr(item, "fill", False)
                color = rgb(item.non_stroking_color if filled else item.stroking_color)
                if item.height <= 2.5 and item.width > 3:
                    weight = item.height if filled and item.height > 0.1 else (item.linewidth or 0.5)
                    page.rules.append((item.x0, item.x1, (item.y0 + item.y1) / 2, max(0.25, min(weight, 3)), color or "000000"))
                elif item.width <= 2.5 and item.height > 3:
                    page.uprights.append(((item.x0 + item.x1) / 2, item.y0, item.y1))
                elif filled and item.height >= 8 and color not in (None, "FFFFFF") and (isinstance(item, LTRect) or is_box(item)):
                    page.fills.append((item.x0, item.y0, item.x1, item.y1, color))
        for g in page.glyphs:
            for x0, y0, x1, y1, uri in links[number] if number < len(links) else []:
                if x0 - 1 <= (g.x0 + g.x1) / 2 <= x1 + 1 and y0 - 1 <= g.y + g.size * 0.25 <= y1 + 1:
                    g.link = uri
        pages.append(page)
    # A few are icons. More means words we would drop without the candidate noticing.
    if lost > max(15, 0.03 * sum(len(p.glyphs) for p in pages)):
        raise Unsupported("Some of the text in this PDF can't be read. Upload the Word version to keep your layout.")
    if not any(g.text.strip() for p in pages for g in p.glyphs):
        raise Unsupported("This PDF has no selectable text. Upload a text-based PDF or the Word version.")
    return pages


def underline(page):
    """Short rules that sit right under words are underlines, not separators."""
    kept = []
    for rule in page.rules:
        x0, x1, y, *_ = rule
        under = [g for g in page.glyphs if x0 - 1 <= (g.x0 + g.x1) / 2 <= x1 + 1 and -0.4 * g.size <= y - g.y <= 0.02 * g.size]
        covered = sum(g.x1 - g.x0 for g in under)
        if under and covered >= 0.7 * (x1 - x0):
            for g in under:
                g.underline = True
        else:
            kept.append(rule)
    page.rules = kept


def joiner(before, after):
    """The glyph whose look a space between two glyphs takes: never stretch a link or underline."""
    return min((before, after), key=lambda g: bool(g.underline) + bool(g.link))


def cells_of(glyphs):
    glyphs.sort(key=lambda g: g.x0)
    spaced = any(not g.text.strip() for g in glyphs[1:-1])
    cells, gap_seen = [], False
    for g in glyphs:
        if not g.text.strip():
            gap_seen = True
            continue
        if not cells:
            cells.append(Cell([g], [(g.text, g)]))
        else:
            last = cells[-1]
            gap = g.x0 - last.x1
            if gap > max(2.2 * g.size, 18):
                cells.append(Cell([g], [(g.text, g)]))
            else:
                if gap_seen or gap > (0.5 if spaced else 0.18) * g.size:
                    last.text.append((" ", joiner(last.glyphs[-1], g)))
                last.glyphs.append(g)
                last.text.append((g.text, g))
        gap_seen = False
    return cells


def rows_of(glyphs, number):
    groups = []
    for g in sorted(glyphs, key=lambda g: -g.y):
        if groups and groups[-1][0].y - g.y < 0.35 * max(g.size, groups[-1][0].size):
            groups[-1].append(g)
        else:
            groups.append([g])
    rows = []
    for group in groups:
        cells = cells_of(group)
        if not cells:
            continue
        found = [g for c in cells for g in c.glyphs]
        row = Row(number, statistics.mode([round(g.y, 1) for g in found]), statistics.mode([g.size for g in found]), cells)
        first = cells[0]
        mark = first.glyphs[0]
        if mark.text in BULLETS:
            if len(first.glyphs) == 1 and len(cells) > 1:
                row.bullet, row.cells = mark, cells[1:]
            elif len(first.glyphs) > 1:
                gap = first.glyphs[1].x0 - mark.x1
                spaced = first.text[1][0] == " "
                if gap > 0.45 * mark.size if mark.text in WEAK_BULLETS else spaced or mark.text in "•●▪":
                    row.bullet = mark
                    row.cells[0] = Cell(first.glyphs[1:], first.text[2 if spaced else 1 :])
        rows.append(row)
    # A value can start close to a long label. The column it shares with the rows around it gives it away.
    for n, row in enumerate(rows):
        columns = [c.x0 for r in rows[max(0, n - 2) : n + 3] if r is not row and not r.bullet for c in r.cells[1:]]
        if row.bullet:
            continue
        for cell in row.cells:
            cut = next((i for i in range(1, len(cell.glyphs)) if cell.glyphs[i].x0 - cell.glyphs[i - 1].x1 > 0.4 * row.size
                        and any(abs(cell.glyphs[i].x0 - x) <= 1 for x in columns)), None)
            if cut:
                at = next(i for i, (_, g) in enumerate(cell.text) if g is cell.glyphs[cut] and cell.text[i][0] != " ")
                value = Cell(cell.glyphs[cut:], cell.text[at:])
                cell.glyphs, cell.text = cell.glyphs[:cut], cell.text[: at - 1] if cell.text[at - 1][0] == " " else cell.text[:at]
                row.cells.insert(row.cells.index(cell) + 1, value)
                break
    return rows


# ---------------------------------------------------------------------- ruled tables


@dataclass
class Table:
    page: int
    xs: list
    ys: list  # top to bottom
    cells: dict  # (row, column) -> [Row]
    fills: dict
    border: tuple

    y = property(lambda self: self.ys[0])


def distinct(values):
    out = []
    for v in sorted(values):
        if not out or v - out[-1] > 3:
            out.append(v)
    return out


def within(value, low, high, outer):
    """A cell's span is half-open, but the outermost cell also takes the table's outer edge."""
    return low <= value < high or outer and value == high


def tables_of(page, number):
    """Take ruled grids, and the text inside them, off the page."""
    lines = [(x0, y, x1, y, r) for r in page.rules for x0, x1, y, *_ in [r]] + [(x, y0, x, y1, None) for x, y0, y1 in page.uprights]
    if len(page.uprights) < 3 or len(lines) > 1500:
        return []
    groups = []
    for line in lines:
        touching = [g for g in groups if any(
            line[0] <= o[2] + 2 and o[0] <= line[2] + 2 and line[1] <= o[3] + 2 and o[1] <= line[3] + 2 for o in g)]
        groups = [g for g in groups if g not in touching] + [[line] + [o for g in touching for o in g]]
    tables = []
    for group in groups:
        rules = [o[4] for o in group if o[4]]
        xs = distinct(o[0] for o in group if not o[4])
        ys = distinct(r[2] for r in rules)[::-1]
        if len(xs) < 3 or len(ys) < 2:
            continue
        inside = [g for g in page.glyphs if xs[0] <= (g.x0 + g.x1) / 2 <= xs[-1] and ys[-1] <= g.y + 0.3 * g.size <= ys[0]]
        if not any(g.text.strip() for g in inside):
            continue
        table = Table(number, xs, ys, {}, {}, (statistics.mode(r[3] for r in rules), statistics.mode(r[4] for r in rules)))
        for i in range(len(ys) - 1):
            for k in range(len(xs) - 1):
                box = [g for g in inside if within((g.x0 + g.x1) / 2, xs[k], xs[k + 1], k == len(xs) - 2)
                       and within(g.y + 0.3 * g.size, ys[i + 1], ys[i], i == 0)]
                table.cells[i, k] = rows_of(box, number)
                mid_x, mid_y = (xs[k] + xs[k + 1]) / 2, (ys[i] + ys[i + 1]) / 2
                for x0, y0, x1, y1, color in page.fills:
                    if x0 <= mid_x <= x1 and y0 <= mid_y <= y1:
                        table.fills[i, k] = color
        taken = {id(g) for g in inside}
        page.glyphs = [g for g in page.glyphs if id(g) not in taken]
        page.rules = [r for r in page.rules if r not in rules]
        page.fills = [f for f in page.fills if not (f[0] >= xs[0] - 3 and f[2] <= xs[-1] + 3 and f[1] >= ys[-1] - 3 and f[3] <= ys[0] + 3)]
        tables.append(table)
    return tables


def wide(cell):
    return len(cell.words) > 25


def label(cell, left):
    """A short item at the left margin: not a "Field:" label, a date, or a bold heading."""
    return (cell.x0 - left <= 6 and len(cell.words.split()) <= 3 and not cell.words.rstrip().endswith(":")
            and not any(g.font[1] for g in cell.glyphs) and not re.search(r"\b(19|20)\d\d\b", cell.words))


def sidebar(page_rows):
    """Short items down the left margin with running text in a column beside them, the way a two-column sidebar reads."""
    left = min(r.x0 for r in page_rows)
    gutters = {round(c.x0) for r in page_rows for c in r.cells[1:]} | {round(r.x0) for r in page_rows if len(r.cells) == 1 and r.x0 > left + 12}
    for gutter in gutters:
        beside = [r for r in page_rows if not r.bullet and any(abs(c.x0 - gutter) <= 6 and wide(c) for c in r.cells)]
        running = [r for r in beside if len(r.cells) == 1]
        items = [r for r in beside if len(r.cells) == 2 and label(r.cells[0], left)]
        if len(running) >= 4 and len(items) >= 4:
            return True
    return False


def refuse_columns(rows):
    for page in {r.page for r in rows}:
        starts = [r.cells[1].x0 for r in rows if r.page == page and len(r.cells) == 2 and min(len(c.words) for c in r.cells) > 12
                  and not re.search(r"\b(19|20)\d\d\b", r.cells[1].words)]
        if sidebar([r for r in rows if r.page == page]) or any(sum(abs(s - x) <= 6 for s in starts) >= 10 for x in starts):
            raise Unsupported("This PDF is laid out in side-by-side columns, which we can't convert without changing it. "
                              "Upload the Word version to keep your layout, or pick a template.")


# ---------------------------------------------------------------- rows to paragraphs


@dataclass
class Para:
    rows: list
    align: str = "left"
    pitch: float = 0
    border: tuple = None
    top_border: tuple = None
    fill: str = None
    bar: tuple = None

    @property
    def first(self):
        return self.rows[0]

    @property
    def last(self):
        return self.rows[-1]

    @property
    def wrap_x(self):
        """Where the second line starts: under the value in a "label    value" row."""
        return self.first.cells[-1].x0 if len(self.first.cells) == 2 else self.first.x0


def first_word(row):
    width, start = 0, row.cells[0].glyphs[0].x0
    for text, g in row.cells[0].text:
        if text == " ":
            break
        width = g.x1 - start
    return width


def is_bold(entry):
    return entry[1].font[1]


def paragraphs_of(rows, left, right, middle=None):
    centers = [(left + right) / 2, middle or (left + right) / 2]
    paras = []
    for row in rows:
        prev = paras[-1] if paras else None
        # A wrapped line can end up centred by chance; lining up with the text above says it is not.
        aligned = prev and prev.align != "center" and abs(row.x0 - prev.wrap_x) <= 2.5
        centered = (not aligned and not row.bullet and len(row.cells) == 1
                    and any(abs((row.x0 + row.x1) / 2 - c) < 4 for c in centers) and row.x0 > left + 12)
        align = "center" if centered else "left"
        if not centered and not row.bullet and len(row.cells) == 1 and row.x0 > centers[0] and abs(row.x1 - right) < 3:
            align = "right"
        if prev and continues(prev, row, align, right):
            if not prev.pitch and prev.last.page == row.page:
                prev.pitch = prev.last.y - row.y
            prev.rows.append(row)
        else:
            paras.append(Para([row], align))
    for p in paras:
        inner = [r.x1 for r in p.rows[:-1]]
        if p.align == "left" and inner and len(p.first.cells) == 1 and max(inner) - min(inner) < 1.5 and right - min(inner) < 3 and len(inner) > 1:
            p.align = "justify"
    return paras


def continues(para, row, align, right):
    last = para.last
    if row.bullet or align != para.align or align == "right" or len(row.cells) > 1 or len(last.cells) > 2:
        return False
    if abs(row.size - last.size) > 0.6:
        return False
    if align != "center" and abs(row.x0 - para.wrap_x) > 2.5:
        return False
    if row.page == last.page:
        pitch = last.y - row.y
        if pitch > 1.75 * row.size or (para.pitch and pitch > para.pitch * 1.12 + 0.3):
            return False
    # Indented past a bullet or a label, the line can only belong to it.
    if para.first.bullet or len(para.first.cells) == 2:
        return True
    # A new "Label: ..." line is a new paragraph even when the one above is full.
    if is_bold(row.cells[0].text[0]) and is_bold(para.first.cells[0].text[0]) and not is_bold(last.cells[0].text[-1]):
        return False
    # A line only wraps when its next word did not fit.
    slack = 0.035 * (right - last.x0)
    if align == "center":
        return (last.x1 - last.x0) + first_word(row) > (right - last.x0) * 0.98
    return last.x1 + 0.2 * row.size + first_word(row) > right - slack


def decorate(paras, pages, left, right):
    """Attach rules and shaded bars to the paragraph they belong to."""
    for number, page in enumerate(pages):
        here = [p for p in paras if p.first.page <= number <= p.last.page]
        for x0, x1, y, weight, color in page.rules:
            hidden = any(f[1] < y < f[3] and f[0] < x1 and f[2] > x0 for f in page.fills)
            if x1 - x0 < 0.4 * (right - left) or (hidden and not any(abs(y - f[1]) < 2 for f in page.fills)):
                continue
            above = [p for p in here if p.last.page == number and p.last.y > y]
            below = [p for p in here if p.first.page == number and p.first.y < y]
            over = min(above, key=lambda p: p.last.y - y, default=None)
            under = max(below, key=lambda p: p.first.y, default=None)
            if over and over.last.y - y < 1.3 * over.last.size:
                over.border = (weight, color, over.last.y - y)
            elif under and y - under.first.y < 2.5 * under.first.size:
                under.top_border = (weight, color, y - under.first.y)
        for x0, y0, x1, y1, color in page.fills:
            small = x1 - x0 < 0.4 * (right - left) or y1 - y0 > 60
            inside = [p for p in here if p.first.page == number and y0 <= p.first.y <= y1 and y0 <= p.last.y <= y1]
            for p in inside:
                if not small or light_on(p, color):
                    p.fill = color
                    p.bar = (x0, y0, x1, y1) if len(inside) == 1 else None


def luminance(color):
    r, g, b = (int(color[i : i + 2], 16) / 255 for i in (0, 2, 4))
    return 0.299 * r + 0.587 * g + 0.114 * b


def light_on(para, color):
    """Light text on a clearly darker bar keeps the bar, whatever its size, or the text disappears."""
    looks = [luminance(g.color) for row in para.rows for c in row.cells for g in c.glyphs]
    return min(looks) >= 0.7 and luminance(color) < min(looks) - 0.3


# ---------------------------------------------------------------------- writing Word


def style_run(run, g, base):
    family, bold, italic, caps = g.font
    if family != base[0]:
        run.font.name = family
        run._r.rPr.rFonts.set(qn("w:hAnsi"), family)
        run._r.rPr.rFonts.set(qn("w:cs"), family)
    size = round(g.size * 2) / 2
    if size != base[1]:
        run.font.size = Pt(size)
    if bold:
        run.bold = True
    if italic:
        run.italic = True
    if caps:
        run.font.small_caps = True
    if g.underline:
        run.underline = True
    if g.color != "000000":
        run.font.color.rgb = RGBColor.from_string(g.color)


def add_text(document, paragraph, entries, base):
    """Runs for [(text, Glyph)], grouped by look, with links kept live."""
    at = 0
    while at < len(entries):
        g = entries[at][1]
        end = at
        while end < len(entries) and entries[end][1].style == g.style:
            end += 1
        run = paragraph.add_run("".join(t for t, _ in entries[at:end]))
        style_run(run, g, base)
        # Letter-spaced headings: the same clear gap between all letters.
        pairs = [(a, b) for (s, a), (t, b) in zip(entries[at:end], entries[at + 1 : end]) if s.strip() and t.strip() and a.y == b.y]
        tracking = statistics.median([b.x0 - a.x1 for a, b in pairs]) if len(pairs) > 2 else 0
        if tracking > 0.06 * g.size:
            spacing = OxmlElement("w:spacing")
            spacing.set(qn("w:val"), str(round(tracking * 20)))
            run._r.get_or_add_rPr().insert_element_before(spacing, "w:w", "w:kern", "w:position", "w:sz", "w:szCs", "w:u", "w:vertAlign")
        if g.link:
            previous = run._r.getprevious()
            if previous is not None and previous.tag == qn("w:hyperlink") and previous.get("jb") == g.link:
                previous.append(run._r)
            else:
                link = OxmlElement("w:hyperlink")
                link.set(qn("r:id"), document.part.relate_to(g.link, RELATIONSHIP_TYPE.HYPERLINK, is_external=True))
                link.set("jb", g.link)
                run._r.addprevious(link)
                link.append(run._r)
        at = end
    for link in paragraph._p.findall(qn("w:hyperlink")):
        link.attrib.pop("jb", None)


def text_of(para):
    """The paragraph's words with line wraps undone; cells are joined by a tab."""
    out = []
    for n, row in enumerate(para.rows):
        for k, cell in enumerate(row.cells):
            if k:
                out.append(("\t", replace(row.cells[k - 1].text[-1][1], underline=False, link=None)))
            elif n and out:
                tail = "".join(t for t, _ in out[-2:])
                if not re.search(r"\w[-/–—]$", tail):
                    out.append((" ", joiner(out[-1][1], cell.text[0][1])))
            out += cell.text
    return out


def set_border(ppr, side, border):
    weight, color, gap = border
    edges = ppr.find(qn("w:pBdr"))
    if edges is None:
        edges = OxmlElement("w:pBdr")
        ppr.insert_element_before(edges, "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:jc", "w:rPr")
    edge = OxmlElement(f"w:{side}")
    for key, value in (("val", "single"), ("sz", max(2, round(weight * 8))), ("space", gap), ("color", color)):
        edge.set(qn(f"w:{key}"), str(value))
    edges.append(edge)
    # Word insists on this order.
    edges[:] = sorted(edges, key=lambda e: ("top", "left", "bottom", "right").index(e.tag.split("}")[1]))


def place_picture(document, paragraph, path, number, page, area, index):
    """A picture, cut from the rendered page and pinned where it was. False when none of it is on the page."""
    x0, y0 = max(0, area[0]), max(0, area[1])
    x1, y1 = min(page.width, area[2]), min(page.height, area[3])
    if x1 <= x0 or y1 <= y0:
        return False
    scale = 200 / 72
    cut = [round(v * scale) for v in (x0, page.height - y1, x1 - x0, y1 - y0)]
    if cut[2] < 1 or cut[3] < 1:
        return False
    try:
        done = subprocess.run(
            ["pdftoppm", "-png", "-r", "200", "-f", str(number + 1), "-l", str(number + 1), "-x", str(cut[0]),
             "-y", str(cut[1]), "-W", str(cut[2]), "-H", str(cut[3]), path],
            capture_output=True, timeout=60)
    except subprocess.TimeoutExpired:
        return False
    if done.returncode or not done.stdout:
        return False
    png = done.stdout
    run = paragraph.add_run()
    inline = run.add_picture(io.BytesIO(png), width=Pt(x1 - x0), height=Pt(y1 - y0))._inline
    emu = lambda v: int(v * 12700)
    anchor = parse_xml(
        f'<wp:anchor {nsdecls("wp", "a", "pic", "r")} distT="0" distB="0" distL="0" distR="0" simplePos="0" '
        f'relativeHeight="{index + 1}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="page"><wp:posOffset>{emu(x0)}</wp:posOffset></wp:positionH>'
        f'<wp:positionV relativeFrom="page"><wp:posOffset>{emu(page.height - y1)}</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{emu(x1 - x0)}" cy="{emu(y1 - y0)}"/><wp:wrapNone/></wp:anchor>')
    for child in list(inline):
        if child.tag != qn("wp:extent"):
            anchor.append(child)
    inline.getparent().replace(inline, anchor)
    return True


def is_heading(p, base):
    """Headings stay with the text below them, as they do in a Word résumé."""
    look = p.first.cells[0].glyphs
    return not p.first.bullet and len(p.rows) == 1 and bool(
        p.border or p.fill or p.first.size > base[1] + 0.6 or all(g.font[1] or g.font[3] for g in look))


def bullet_list(document, mark, made):
    """A list definition that draws this bullet character in the résumé's own font."""
    key = mark.text, mark.font[0]
    if key not in made:
        numbering = document.part.numbering_part.element
        number = 900 + len(made)
        family = mark.font[0]
        numbering.insert(0, parse_xml(
            f'<w:abstractNum {nsdecls("w")} w:abstractNumId="{number}"><w:multiLevelType w:val="hybridMultilevel"/>'
            f'<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{mark.text}"/><w:lvlJc w:val="left"/>'
            f'<w:rPr><w:rFonts w:ascii="{family}" w:hAnsi="{family}" w:cs="{family}" w:hint="default"/><w:b w:val="0"/><w:i w:val="0"/></w:rPr>'
            f"</w:lvl></w:abstractNum>"))
        made[key] = numbering.add_num(number).numId
    return made[key]


class Writer:
    def __init__(self, document, base):
        self.document, self.base, self.bullets = document, base, {}

    def paragraph(self, paragraph, p, left, right, top):
        """Write p into an empty paragraph. top is the space's upper edge, or None at a page top.
        Returns where the paragraph ends."""
        shape, first = paragraph.paragraph_format, p.first
        line = p.pitch or 1.2 * first.size
        if top is not None and not p.pitch:
            line = min(line, max((top - first.y) / 0.8, 0.8 * first.size))
        before = top - first.y - 0.8 * line if top is not None else 0
        ppr = paragraph._p.get_or_add_pPr()
        if p.top_border:
            space = max(0, round(p.top_border[2] - 0.8 * line))
            before -= space + p.top_border[0]
            set_border(ppr, "top", (p.top_border[0], p.top_border[1], space))
        end = p.last.y - 0.2 * line
        if p.border:
            space = max(0, round(p.border[2] - 0.2 * line))
            end -= space + p.border[0]
            set_border(ppr, "bottom", (p.border[0], p.border[1], space))
        if p.bar:
            # Shading only covers the line itself: edges in its colour pad it out to the bar's real size.
            edge = lambda gap: (0.25, p.fill, max(0, min(31, round(gap - 0.25))))
            if not p.top_border and top is not None:
                over = edge(min(p.bar[3] - first.y - 0.8 * line, before))
                before -= over[2] + over[0]
                set_border(ppr, "top", over)
            set_border(ppr, "left", edge(first.x0 - p.bar[0]))
            if not p.border:
                under = edge(p.last.y - 0.2 * line - p.bar[1])
                end -= under[2] + under[0]
                set_border(ppr, "bottom", under)
            if p.align == "left":
                shape.right_indent = Pt(right - p.bar[2])
            else:
                set_border(ppr, "right", edge(p.bar[2] - right))
        if p.fill:
            shade = OxmlElement("w:shd")
            for key, value in (("val", "clear"), ("color", "auto"), ("fill", p.fill)):
                shade.set(qn(f"w:{key}"), value)
            ppr.insert_element_before(shade, "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:jc", "w:rPr")
        shape.line_spacing_rule = WD_LINE_SPACING.EXACTLY
        shape.line_spacing = Pt(round(line * 20) / 20)
        shape.space_before = Pt(max(0, round(before * 20) / 20))
        shape.space_after = Pt(0)
        if is_heading(p, self.base):
            shape.keep_with_next = True

        values = [c for c in first.cells[1:] if right - c.x1 >= 12]
        if first.bullet:
            number = ppr.get_or_add_numPr()
            number.get_or_add_ilvl().val = 0
            number.get_or_add_numId().val = bullet_list(self.document, first.bullet, self.bullets)
            shape.left_indent = Pt(first.x0 - left)
            shape.first_line_indent = Pt(first.bullet.x0 - first.x0)
            shape.tab_stops.add_tab_stop(Pt(first.x0 - left))
        elif len(first.cells) == 2 and (values or len(p.rows) > 1):
            shape.left_indent = Pt(p.wrap_x - left)
            shape.first_line_indent = Pt(first.x0 - p.wrap_x)
        elif p.align in ("left", "justify") and first.x0 - left > 0.5:
            shape.left_indent = Pt(min(r.x0 for r in p.rows) - left)
        shape.alignment = {"center": WD_ALIGN_PARAGRAPH.CENTER, "right": WD_ALIGN_PARAGRAPH.RIGHT,
                           "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}.get(p.align)
        for cell in first.cells[1:]:
            if cell in values or len(p.rows) > 1:
                shape.tab_stops.add_tab_stop(Pt(cell.x0 - left))
            else:
                shape.tab_stops.add_tab_stop(Pt(cell.x1 - left), WD_TAB_ALIGNMENT.RIGHT)
        # Word sizes are half points, so text can come out a hair wider than in the PDF.
        # A little room past the margin keeps the last word of a full line on that line.
        if p.align in ("left", "center") and not (p.border or p.top_border or p.fill):
            spare = Pt(0.012 * (right - left))
            shape.right_indent = -spare
            if p.align == "center":
                shape.left_indent = -spare
        add_text(self.document, paragraph, text_of(p), self.base)
        return end

    def table(self, t):
        rows, columns = len(t.ys) - 1, len(t.xs) - 1
        pad = max(0, min([r.x0 - t.xs[k] for (_, k), found in t.cells.items() for r in found], default=5))
        grid = self.document.add_table(rows, columns)
        grid.autofit = False
        properties = grid._tbl.tblPr
        weight, color = max(2, round(t.border[0] * 8)), t.border[1]
        edges = "".join(f'<w:{e} w:val="single" w:sz="{weight}" w:space="0" w:color="{color}"/>'
                        for e in ("top", "left", "bottom", "right", "insideH", "insideV"))
        margins = "".join(f'<w:{e} w:w="{round(w * 20)}" w:type="dxa"/>' for e, w in (("top", 0), ("left", pad), ("bottom", 0), ("right", 0)))
        offset = round((t.xs[0] + pad - self.left) * 20)
        for xml in (f'<w:tblInd {nsdecls("w")} w:w="{offset}" w:type="dxa"/>', f'<w:tblBorders {nsdecls("w")}>{edges}</w:tblBorders>',
                    f'<w:tblCellMar {nsdecls("w")}>{margins}</w:tblCellMar>'):
            look = properties.find(qn("w:tblLook"))
            element = parse_xml(xml)
            layout = properties.find(qn("w:tblLayout"))
            if element.tag != qn("w:tblCellMar") and layout is not None:
                layout.addprevious(element)
            elif look is not None:
                look.addprevious(element)
            else:
                properties.append(element)
        for k in range(columns):
            grid.columns[k].width = Pt(t.xs[k + 1] - t.xs[k])
        for i in range(rows):
            grid.rows[i].height = Pt(t.ys[i] - t.ys[i + 1])
            for k in range(columns):
                cell = grid.cell(i, k)
                cell.width = Pt(t.xs[k + 1] - t.xs[k])
                if (i, k) in t.fills:
                    cell._tc.get_or_add_tcPr().append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="{t.fills[i, k]}"/>'))
                top = t.ys[i]
                for n, p in enumerate(paragraphs_of(t.cells[i, k], t.xs[k] + pad, t.xs[k + 1])):
                    paragraph = cell.add_paragraph() if n else cell.paragraphs[0]
                    top = self.paragraph(paragraph, p, t.xs[k] + pad, t.xs[k + 1], top)


def convert(path, out):
    pages = read(path)
    tables, rows = [], []
    for number, page in enumerate(pages):
        tables += tables_of(page, number)
        underline(page)
        rows += rows_of(page.glyphs, number)
    if not rows:
        raise Unsupported("This PDF is one large table, which we can't convert without changing it. Upload the Word version to keep your layout.")
    refuse_columns(rows)
    left = max(0, min((r.bullet or r.cells[0]).x0 for r in rows))
    # The right margin is where full lines end; one stray overhang must not move it.
    ends = sorted((r.x1 for r in rows), reverse=True)
    right = ends[min(2, len(ends) - 1)]
    paras = paragraphs_of(rows, left, right, pages[0].width / 2)
    decorate(paras, pages, left, right)

    styles = [(g.font[0], round(g.size * 2) / 2) for r in rows for c in r.cells for g in c.glyphs]
    base = statistics.mode(styles)
    document = docx.Document()
    normal = document.styles["Normal"]
    normal.font.name, normal.font.size = base[0], Pt(base[1])
    for key in ("w:hAnsi", "w:cs", "w:eastAsia"):
        normal.element.rPr.rFonts.set(qn(key), base[0])
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.widow_control = False
    contextual = document.styles["List Bullet"].element.pPr.find(qn("w:contextualSpacing"))
    if contextual is not None:
        contextual.getparent().remove(contextual)

    section = document.sections[0]
    section.page_width, section.page_height = Pt(pages[0].width), Pt(pages[0].height)
    top = max(0, min([pages[r.page].height - r.y - 0.96 * r.size for r in rows] + [pages[t.page].height - t.y for t in tables]))
    lowest = min([r.y - 0.24 * r.size for r in rows] + [t.ys[-1] for t in tables])
    section.top_margin = Pt(top)
    bottom = max(0, min(lowest - 3, max(top, 36)))
    section.bottom_margin = Pt(bottom)
    section.left_margin, section.right_margin = Pt(left), Pt(max(0, pages[0].width - right - 1))
    section.header_distance = section.footer_distance = Pt(0)

    writer = Writer(document, base)
    writer.left = left
    blocks = sorted(paras + tables, key=lambda b: (b.page, -b.y) if isinstance(b, Table) else (b.first.page, -b.first.y))
    number, edge, paragraph, illustrated, drawn = 0, None, None, set(), 0
    starts_text = {p.first.page for p in paras}

    def illustrate(here, anchor):
        nonlocal drawn
        illustrated.add(here)
        page = pages[here]
        for area in page.images:
            w, h = area[2] - area[0], area[3] - area[1]
            if w > 4 and h > 4 and w * h < 0.4 * page.width * page.height and drawn < 20:
                if place_picture(document, anchor, path, here, page, area, drawn):
                    drawn += 1

    for block in blocks:
        here = block.page if isinstance(block, Table) else block.first.page
        fresh = here != number
        new_page = False
        if here != number:
            # More room left than the next few lines need means the candidate started a new page here.
            new_page = edge is not None and edge - bottom > 60
            number, edge = here, None
        if isinstance(block, Table):
            # A page that opens with a table and has pictures needs its own paragraph: the one in front may be on the page above.
            own_page = fresh and here not in starts_text and bool(pages[here].images)
            if paragraph is None:
                # Word joins two tables that touch, so a hairline paragraph keeps them apart.
                paragraph = document.add_paragraph()
                paragraph.paragraph_format.line_spacing = Pt(1)
            elif new_page or own_page:
                paragraph = document.add_paragraph()
                paragraph.paragraph_format.line_spacing = Pt(1)
            if new_page or own_page:
                paragraph.paragraph_format.page_break_before = True
            if edge is not None:
                paragraph.paragraph_format.space_after = Pt(max(0, edge - block.y))
            writer.table(block)
            # A page with no text of its own is anchored in the paragraph that sits in front of its table.
            if here not in illustrated and here not in starts_text:
                illustrate(here, paragraph)
            edge, paragraph = block.ys[-1], None
            continue
        paragraph = document.add_paragraph(style="List Bullet" if block.first.bullet else None)
        if new_page:
            paragraph.paragraph_format.page_break_before = True
        edge = writer.paragraph(paragraph, block, left, right, edge)
        number = block.last.page
        if here not in illustrated:
            illustrate(here, paragraph)
    if paragraph is None:
        document.add_paragraph().paragraph_format.line_spacing = Pt(1)
    document.save(out)
