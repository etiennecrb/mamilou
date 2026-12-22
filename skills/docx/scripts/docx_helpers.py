"""What python-docx has no call for, as functions to import in your own script:

    import sys
    sys.path.insert(0, "/opt/mamilou/skills/docx/scripts")
    from docx_helpers import *

Every function takes python-docx objects (Document, Section, Paragraph, Table, _Cell) and changes them in place.
"""

from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
# The settings that come after w:updateFields in the schema's sequence (ECMA-376, CT_Settings).
SETTINGS_AFTER_UPDATE_FIELDS = (
    "hdrShapeDefaults",
    "footnotePr",
    "endnotePr",
    "compat",
    "docVars",
    "rsids",
    "attachedSchema",
    "themeFontLang",
    "clrSchemeMapping",
    "doNotIncludeSubdocsInStats",
    "doNotAutoCompressPictures",
    "forceUpgrade",
    "captions",
    "readModeInkLockDown",
    "smartTagType",
    "shapeDefaults",
    "doNotEmbedSmartTags",
    "decimalSymbol",
    "listSeparator",
)

__all__ = [
    "add_field",
    "add_hyperlink",
    "add_page_numbers",
    "add_table_of_contents",
    "keep_row_together",
    "repeat_header_row",
    "set_column_widths",
    "set_fonts",
    "shade_cell",
    "use_a4",
]


def use_a4(section, margin_cm: float = 2.0, landscape: bool = False) -> None:
    """A4 paper with even margins. python-docx's blank document is US Letter, which a printer in Europe complains
    about."""
    width, height = Cm(21.0), Cm(29.7)
    if landscape:
        from docx.enum.section import WD_ORIENT

        section.orientation = WD_ORIENT.LANDSCAPE
        width, height = height, width
    section.page_width, section.page_height = width, height
    for side in ("top_margin", "bottom_margin", "left_margin", "right_margin"):
        setattr(section, side, Cm(margin_cm))


def _use_font(style, name: str) -> None:
    """The style's font for every script, East-Asian and complex ones too, and no theme font: Word would take the
    theme's before the one named."""
    fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
    for slot in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        fonts.set(qn(slot), name)
    for theme in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        fonts.attrib.pop(qn(theme), None)


def set_fonts(
    doc, body: str = "Calibri", headings: str | None = None, size: float = 11, heading_color: str | None = None
) -> None:
    """One body font for the whole document, and one for headings (the body's by default). `heading_color` is a hex
    color such as "1F3864"; None keeps the template's."""
    normal = doc.styles["Normal"]
    _use_font(normal, body)
    normal.font.size = Pt(size)
    for style in doc.styles:
        if style.name.startswith("Heading") or style.name == "Title":
            _use_font(style, headings or body)
            if heading_color is not None:
                style.font.color.rgb = RGBColor.from_string(heading_color)


def add_field(paragraph, instruction: str, placeholder: str = "1"):
    """A field such as PAGE, NUMPAGES, DATE \\@ "d MMMM yyyy" or TOC; Word fills it in, and `placeholder` shows until it
    does. Returns the run holding the placeholder."""

    def mark(kind):
        run = paragraph.add_run()
        char = OxmlElement("w:fldChar")
        char.set(qn("w:fldCharType"), kind)
        run._r.append(char)
        return run

    mark("begin")
    instr_run = paragraph.add_run()
    instr = OxmlElement("w:instrText")
    instr.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    instr.text = f" {instruction} "
    instr_run._r.append(instr)
    mark("separate")
    shown = paragraph.add_run(placeholder)
    mark("end")
    return shown


def add_page_numbers(section, template: str = "{PAGE} / {NUMPAGES}", align: str = "center", size: float = 9) -> None:
    """Page numbers in the section's footer, such as "Page {PAGE} of {NUMPAGES}"; align is left, center or right."""
    paragraph = section.footer.paragraphs[0] if section.footer.paragraphs else section.footer.add_paragraph()
    paragraph.alignment = {
        "left": WD_ALIGN_PARAGRAPH.LEFT,
        "center": WD_ALIGN_PARAGRAPH.CENTER,
        "right": WD_ALIGN_PARAGRAPH.RIGHT,
    }[align]
    text = template
    while text:
        start = text.find("{")
        end = text.find("}", start)
        if start < 0 or end < 0:
            paragraph.add_run(text)
            break
        if start > 0:
            paragraph.add_run(text[:start])
        add_field(paragraph, text[start + 1 : end])
        text = text[end + 1 :]
    for run in paragraph.runs:
        run.font.size = Pt(size)


def add_hyperlink(paragraph, url: str, text: str, color: str = "0563C1", underline: bool = True):
    """A clickable link at the end of the paragraph."""
    rel_id = paragraph.part.relate_to(
        url, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True
    )
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), rel_id)
    run = OxmlElement("w:r")
    properties = OxmlElement("w:rPr")
    tint = OxmlElement("w:color")
    tint.set(qn("w:val"), color)
    properties.append(tint)
    if underline:
        line = OxmlElement("w:u")
        line.set(qn("w:val"), "single")
        properties.append(line)
    run.append(properties)
    words = OxmlElement("w:t")
    words.text = text
    words.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    run.append(words)
    link.append(run)
    paragraph._p.append(link)
    return link


def add_table_of_contents(paragraph, levels: str = "1-3") -> None:
    """A table of contents of the Heading 1 to 3 paragraphs. It is a placeholder until something fills it in: run
    scripts/update_fields.py on the saved file, or Word does it on opening, after asking to update fields. Headings
    must use the built-in Heading styles."""
    add_field(paragraph, f'TOC \\o "{levels}" \\h \\z \\u', "Table of contents: update fields to fill it in.")
    settings = paragraph.part.document.settings.element
    update = settings.find(qn("w:updateFields"))
    if update is None:
        update = OxmlElement("w:updateFields")
        # Word refuses settings out of the schema's order: this one goes before these, and before any extension.
        later = {qn(f"w:{tag}") for tag in SETTINGS_AFTER_UPDATE_FIELDS}
        following = next((child for child in settings if child.tag in later or not child.tag.startswith(W)), None)
        if following is None:
            settings.append(update)
        else:
            following.addprevious(update)
    update.set(qn("w:val"), "true")


def shade_cell(cell, color: str) -> None:
    """A cell's background, as hex ("D9E2F3")."""
    properties = cell._tc.get_or_add_tcPr()
    for old in properties.findall(qn("w:shd")):
        properties.remove(old)
    shading = OxmlElement("w:shd")
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), color)
    # Word refuses a file whose cell properties are out of the schema's order: shading goes before these.
    later = {
        qn(f"w:{tag}")
        for tag in (
            "noWrap",
            "tcMar",
            "textDirection",
            "tcFitText",
            "vAlign",
            "hideMark",
            "headers",
            "cellIns",
            "cellDel",
            "cellMerge",
            "tcPrChange",
        )
    }
    following = next((child for child in properties if child.tag in later), None)
    if following is None:
        properties.append(shading)
    else:
        following.addprevious(shading)


def set_column_widths(table, widths_cm) -> None:
    """Fixed column widths, in cm. Word reads each cell's width, LibreOffice the table grid: this sets both."""
    table.autofit = False
    grid = table._tbl.tblGrid
    for column, width in zip(grid.findall(qn("w:gridCol")), widths_cm, strict=False):
        column.set(qn("w:w"), str(int(Cm(width).twips)))
    for row in table.rows:
        # The row's own cells: `row.cells` gives a merged one once for each column, and the one above for a cell merged
        # with it.
        column = row.grid_cols_before
        for cell in row._tr.tc_lst:
            if spanned := widths_cm[column : column + cell.grid_span]:
                cell.width = Cm(sum(spanned))
            column += cell.grid_span


def repeat_header_row(row) -> None:
    """Repeat this row at the top of every page the table runs onto."""
    properties = row._tr.get_or_add_trPr()
    header = OxmlElement("w:tblHeader")
    header.set(qn("w:val"), "true")
    properties.append(header)


def keep_row_together(row) -> None:
    """Never split this row across two pages."""
    properties = row._tr.get_or_add_trPr()
    rule = OxmlElement("w:cantSplit")
    rule.set(qn("w:val"), "true")
    properties.append(rule)
