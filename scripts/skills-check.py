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
from PIL import Image
from PIL.ImageCms import ImageCmsProfile, createProfile
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls as slide_names
from pptx.oxml.ns import qn as slide_tag
from pptx.util import Inches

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


if __name__ == "__main__":
    unittest.main(verbosity=2)
