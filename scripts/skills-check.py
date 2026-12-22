"""Checks the scripts of the document skills (skills/docx, pdf, pptx and xlsx) on small files made here, such as those
people bring: a phone's photo, a scanner's page stored sideways, a template with merged cells. It needs the programs of
the sandbox's image, where scripts/sandbox-check.sh runs it, and writes in the folder it is run from.
"""

import json
import re
import subprocess
import sys
import unittest
from io import BytesIO
from pathlib import Path

from docx import Document
from docx.oxml.ns import nsdecls as word_names
from docx.oxml.ns import qn as word_tag
from docx.shared import Cm
from openpyxl import Workbook
from PIL import Image, ImageChops
from PIL.ImageCms import ImageCmsProfile, createProfile
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls as slide_names
from pptx.oxml.ns import qn as slide_tag
from pptx.util import Inches
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, NameObject, NullObject, RectangleObject, TextStringObject
from reportlab.pdfgen import canvas

SKILLS = Path(__file__).resolve().parent.parent / "skills"
sys.path += [str(SKILLS / skill / "scripts") for skill in ("docx", "pptx")]

import docx_helpers  # noqa: E402
import pptx_helpers  # noqa: E402

ON_ITS_SIDE = Image.Exif()
ON_ITS_SIDE[0x0112] = 6  # to be turned a quarter clockwise


def run(script: str, *args) -> subprocess.CompletedProcess:
    """A skill's script, such as pdf/pdf_form.py, with what it printed."""
    skill, name = script.split("/")
    command = ["python3", str(SKILLS / skill / "scripts" / name), *map(str, args)]
    return subprocess.run(command, capture_output=True, text=True)


def picture(color: str, **options) -> BytesIO:
    """A JPEG of one color, stored 40 pixels wide and 30 high."""
    file = BytesIO()
    Image.new("RGB", (40, 30), color).save(file, "JPEG", **options)
    file.seek(0)
    return file


class Slides(unittest.TestCase):
    def setUp(self):
        self.deck = Presentation()
        self.slide = self.deck.slides.add_slide(pptx_helpers.layout(self.deck))

    def test_a_copied_slide_links_to_what_the_first_one_does(self):
        # The copy gets no notes, so its links to the pictures have other names than the slide's.
        pptx_helpers.set_notes(self.slide, "What to say")
        _, behind = self.slide.part.get_or_add_image_part(picture("navy"))
        fill = f'<p:bgPr><a:blipFill><a:blip r:embed="{behind}"/></a:blipFill></p:bgPr>'
        self.slide._element.cSld.insert(0, parse_xml(f"<p:bg {slide_names('p', 'a', 'r')}>{fill}</p:bg>"))
        shape = self.slide.shapes.add_picture(picture("orange"), 0, 0)
        shape._element.set(slide_tag("r:dm"), behind)  # as a diagram names its data
        copy = pptx_helpers.duplicate_slide(self.deck, 0)

        def linked(slide) -> list:
            names = [node.get(slide_tag(key)) for node in slide._element.cSld.iter() for key in ("r:embed", "r:dm")]
            return [slide.part.related_part(name).partname for name in names if name]

        self.assertEqual(len(linked(self.slide)), 3)
        self.assertEqual(linked(copy), linked(self.slide))

    def test_a_photo_a_phone_stored_on_its_side_stands_upright(self):
        profile = ImageCmsProfile(createProfile("sRGB")).tobytes()
        stored = picture("green", exif=ON_ITS_SIDE, icc_profile=profile, quality=80).getvalue()
        Path("photo.jpg").write_bytes(stored)
        shown = pptx_helpers.add_picture_fit(self.slide, "photo.jpg", 0, 0, Inches(5), Inches(6))
        self.assertEqual(shown.image.size, (30, 40))
        self.assertEqual((shown.width, shown.height), (Inches(4.5), Inches(6)))
        before, after = (Image.open(BytesIO(file)) for file in (stored, shown.image.blob))
        self.assertEqual(after.info["icc_profile"], profile)
        self.assertEqual(after.quantization, before.quantization)

    def test_a_scan_stored_on_its_side_goes_in_however_it_is_compressed(self):
        for mode, compression in (("RGB", "tiff_lzw"), ("1", "group4")):
            with self.subTest(compression=compression):
                Image.new(mode, (40, 30)).save("scan.tif", compression=compression, exif=ON_ITS_SIDE)
                shown = pptx_helpers.add_picture_fit(self.slide, "scan.tif", 0, 0, Inches(5), Inches(6))
                self.assertEqual((shown.image.size, shown.width), ((30, 40), Inches(4.5)))

    def test_a_photo_cut_short_goes_in_as_it_is(self):
        stored = picture("green", exif=ON_ITS_SIDE).getvalue()[:-20]
        Path("photo.jpg").write_bytes(stored)
        shown = pptx_helpers.add_picture_fit(self.slide, "photo.jpg", 0, 0, Inches(4), Inches(4))
        self.assertEqual(shown.image.blob, stored)

    def test_a_photo_that_holds_a_second_picture_goes_in(self):
        depth = Image.new("L", (40, 30))
        Image.new("RGB", (400, 300)).save("photo.jpg", "MPO", save_all=True, append_images=[depth])
        shown = pptx_helpers.add_picture_fit(self.slide, "photo.jpg", 0, 0, Inches(4), Inches(4))
        self.assertEqual((shown.width, shown.height), (Inches(4), Inches(3)))

    def test_the_outline_goes_past_a_kind_python_pptx_cannot_name(self):
        data = CategoryChartData()
        data.categories = ["a", "b"]
        data.add_series("s", (1, 2))
        chart = self.slide.shapes.add_chart(XL_CHART_TYPE.PIE, 0, 0, Inches(3), Inches(3), data).chart
        chart._chartSpace.find(".//" + slide_tag("c:pieChart")).tag = slide_tag("c:pie3DChart")
        line = pptx_helpers.add_box(self.slide, 0, 0, Inches(3), 0)
        line._element.spPr.find(slide_tag("a:prstGeom")).set("prst", "line")
        self.deck.save("kinds.pptx")
        outline = run("pptx/pptx_outline.py", "kinds.pptx")
        self.assertRegex(outline.stdout, r"(?s)\(chart\).*\(shape\)", outline.stderr)


class Documents(unittest.TestCase):
    def test_the_structure_marks_moved_text_and_takes_no_tab_stop_for_text(self):
        doc = Document()
        doc.add_paragraph("Total\t42 €").paragraph_format.tab_stops.add_tab_stop(Cm(8))
        for label, tag in (("From ", "moveFrom"), ("To ", "moveTo")):
            moved = f'<w:{tag} {word_names("w")} w:id="1" w:author="A"><w:r><w:t>moved</w:t></w:r></w:{tag}>'
            doc.add_paragraph(label)._p.append(parse_xml(moved))
        doc.save("moved.docx")
        shown = re.findall(r"^\[p\d\] \(Normal\) (.*)$", run("docx/docx_inspect.py", "moved.docx").stdout, re.MULTILINE)
        self.assertEqual(shown, ["Total\t42 €", "From {-moved-}", "To {+moved+}"])

    def test_the_structure_shows_an_emoji_as_word_stores_it(self):
        # As a symbol for the versions that know it, and as text for the others.
        names = f'{word_names("w")} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
        either = '<mc:Choice Requires="w16se"/><mc:Fallback><w:t>🎂</w:t></mc:Fallback>'
        emoji = f"<w:r {names}><mc:AlternateContent>{either}</mc:AlternateContent></w:r>"
        doc = Document()
        doc.add_paragraph("A cake: ")._p.append(parse_xml(emoji))
        doc.save("emoji.docx")
        self.assertIn("[p0] (Normal) A cake: 🎂\n", run("docx/docx_inspect.py", "emoji.docx").stdout)

    def test_a_replacement_of_two_lines_breaks_the_line(self):
        doc = Document()
        doc.add_paragraph("Address: [ADDRESS].")
        doc.save("blank.docx")
        run("docx/docx_replace.py", "blank.docx", "filled.docx", "--replace", "[ADDRESS]", "1 rue X\n75001 Paris")
        line = Document("filled.docx").paragraphs[0]
        self.assertEqual(line.text, "Address: 1 rue X\n75001 Paris.")
        self.assertEqual(len(line._p.xpath(".//w:br")), 1)

    def test_the_body_font_wins_over_a_theme_the_template_names(self):
        doc = Document()
        fonts = doc.styles["Normal"].element.get_or_add_rPr().get_or_add_rFonts()
        fonts.set(word_tag("w:asciiTheme"), "majorHAnsi")
        docx_helpers.set_fonts(doc, body="Arial")
        self.assertEqual(fonts.get(word_tag("w:ascii")), "Arial")
        self.assertIsNone(fonts.get(word_tag("w:asciiTheme")))

    def test_a_merged_cell_is_as_wide_as_its_columns(self):
        table = Document().add_table(3, 3)
        table.cell(0, 0).merge(table.cell(0, 2))
        table.cell(1, 0).merge(table.cell(2, 0))
        docx_helpers.set_column_widths(table, [4, 9, 3])
        widths = [[round(cell.width.cm) for cell in row._tr.tc_lst] for row in table.rows]
        self.assertEqual(widths, [[16], [4, 9, 3], [4, 9, 3]])

    def test_fields_are_filled_in_a_docx_only(self):
        subprocess.run(["pandoc", "-o", "text.odt"], input="Some text.", text=True, check=True)
        before = Path("text.odt").read_bytes()
        self.assertIn("a name ending in .docx", run("docx/update_fields.py", "text.odt").stderr)
        self.assertEqual(Path("text.odt").read_bytes(), before)


class Sheets(unittest.TestCase):
    def test_an_empty_text_is_a_formulas_result(self):
        book = Workbook()
        book.active["A1"], book.active["A2"] = '=IF(B1=0,"",1/B1)', "=1+1"
        book.save("guard.xlsx")
        self.assertIn(",1/B1) -> ?\n  A2 =1+1 -> ?\n", run("xlsx/xlsx_inspect.py", "guard.xlsx").stdout)
        self.assertNotIn("formulas_without_result", json.loads(run("xlsx/recalc.py", "guard.xlsx").stdout))
        self.assertIn(",1/B1) -> ''\n  A2 =1+1 -> 2\n", run("xlsx/xlsx_inspect.py", "guard.xlsx").stdout)


def scan(turn: int, corner: tuple[int, int]) -> PdfWriter:
    """A page shown 842 points wide and 595 high, with two rows of words. Its content is stored turned by `turn`
    degrees, as a scanner may, in a box whose lower left corner is `corner`."""
    width, height = (595, 842) if turn in (90, 270) else (842, 595)
    file = BytesIO()
    sheet = canvas.Canvas(file)
    sheet.translate(*corner)
    sheet.translate(*{0: (0, 0), 90: (width, 0), 180: (width, height), 270: (0, height)}[turn])
    sheet.rotate(turn)
    for y, words in ((400, ("Label", "12,50")), (380, ("Other", "7,00"))):
        for x, word in zip((100, 400), words, strict=True):
            sheet.drawString(x, y, word)
    sheet.save()
    writer = PdfWriter(clone_from=PdfReader(file))
    writer.pages[0].mediabox = RectangleObject((*corner, corner[0] + width, corner[1] + height))
    writer.pages[0].rotate(turn)
    return writer


def drawn(path: str) -> Image.Image:
    """A PDF's first page as a reader draws it, a pixel to the point."""
    subprocess.run(["pdftoppm", "-png", "-r", "72", "-singlefile", path, "drawn"], check=True)
    return Image.open("drawn.png").convert("L")


class Pdfs(unittest.TestCase):
    def test_text_written_beside_a_word_lands_there_on_any_page(self):
        for turn in (0, 90, 180, 270):
            for corner in ((0, 0), (50, 80), (900, 900)):
                with self.subTest(turn=turn, corner=corner):
                    scan(turn, corner).write("scan.pdf")
                    found = run("pdf/pdf_form.py", "words", "scan.pdf", "--find", "Label").stdout
                    x1, top = (float(re.search(rf"{side}=(\S+)", found)[1]) for side in ("x1", "top"))
                    text = {"page": 1, "x": x1 + 6, "top": top, "text": "beside\nunder", "size": 12}
                    Path("texts.json").write_text(json.dumps([text]))
                    run("pdf/pdf_form.py", "write", "scan.pdf", "texts.json", "written.pdf")
                    shown = subprocess.run(["pdftotext", "-layout", "written.pdf", "-"], capture_output=True, text=True)
                    self.assertRegex(shown.stdout, r"Label beside +12,50\nOther +under")
                    left, above, *_ = ImageChops.difference(drawn("scan.pdf"), drawn("written.pdf")).getbbox()
                    self.assertAlmostEqual(left, x1 + 6, delta=2)
                    self.assertAlmostEqual(above, top, delta=2)

    def test_a_page_turned_by_nothing_is_read_as_it_is_stored(self):
        writer = scan(0, (0, 0))
        writer.pages[0][NameObject("/Rotate")] = NullObject()
        writer.write("scan.pdf")
        Path("texts.json").write_text(json.dumps([{"page": 1, "x": 200, "top": 185, "text": "beside"}]))
        run("pdf/pdf_form.py", "write", "scan.pdf", "texts.json", "written.pdf")
        self.assertRegex(run("pdf/pdf_form.py", "words", "written.pdf").stdout, r"x0=200\.0 .* top=18\d\.\d .* beside")

    def test_a_table_is_cut_where_its_words_are(self):
        scan(0, (50, 80)).write("scan.pdf")
        found = run("pdf/pdf_form.py", "words", "scan.pdf").stdout
        sides = [[float(value) for value in re.findall(r"=(\S+)", line)] for line in found.splitlines()[1:]]
        left, right = min(side[0] for side in sides), max(side[1] for side in sides)
        above, below = min(side[2] for side in sides), max(side[3] for side in sides)
        cut = ["--columns", f"{left - 1},300,{right + 1}", "--between", f"{above - 1},{below + 1}"]
        self.assertIn("Label | 12,50\nOther | 7,00\n", run("pdf/pdf_tables.py", "scan.pdf", *cut).stdout)

    def test_a_fields_box_is_where_the_page_shows_it(self):
        writer = scan(90, (50, 80))
        field = {"/Subtype": NameObject("/Widget"), "/FT": NameObject("/Tx"), "/T": TextStringObject("name")}
        field["/Rect"] = RectangleObject((230, 180, 250, 280))
        writer.add_annotation(0, DictionaryObject({NameObject(key): value for key, value in field.items()}))
        writer.write("form.pdf")
        (found,) = json.loads(run("pdf/pdf_form.py", "fields", "form.pdf").stdout)
        self.assertEqual(found["boxes"], [{"page": 1, "x0": 100, "top": 180, "x1": 200, "bottom": 200}])

    def test_every_field_keeps_its_accents(self):
        # Each field's look has a font of its own, whose encoding qpdf cannot draw with.
        sheet = canvas.Canvas("form.pdf")
        for y, name in ((700, "first"), (600, "second")):
            sheet.acroForm.textfield(name=name, x=100, y=y, width=200, height=20)
        sheet.showPage()
        sheet.save()
        Path("values.json").write_text(json.dumps({"first": "Élodie", "second": "Zoé"}))
        run("pdf/pdf_form.py", "fill", "form.pdf", "values.json", "filled.pdf", "--flatten")
        shown = subprocess.run(["pdftotext", "filled.pdf", "-"], capture_output=True, text=True).stdout
        self.assertEqual(shown.split(), ["Élodie", "Zoé"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
