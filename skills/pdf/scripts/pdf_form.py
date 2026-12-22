#!/usr/bin/env python3
"""Fill in PDF forms: the fillable kind, and the printed kind that only has blanks.

    pdf_form.py fields FORM.pdf                          the form's fields, as JSON
    pdf_form.py fill FORM.pdf VALUES.json OUT.pdf [--flatten]
    pdf_form.py words FORM.pdf --page N [--find TEXT]    words with their positions, to place text on a printed form
    pdf_form.py write FORM.pdf TEXTS.json OUT.pdf        write text at positions, on any PDF

fields lists each field's name, type (text, checkbox, radio, choice, signature), current value, page and box. A
checkbox or radio lists the values that select it in "states" (often "/Yes" or "/On"), and a choice lists its
"options".

fill takes {"field name": value}: text for a text field, one of the field's states for a checkbox or radio (or true
and false for a checkbox), one of the options for a choice. --flatten bakes the values into the page, so nobody can
change them: for sending a finished form, not a draft.

words prints each word of a page with x0, x1, top and bottom in points from the page's top-left corner (72 points to
the inch), the same frame write uses. --find keeps the words containing TEXT.

write takes a list of {"page": 1, "x": 120, "top": 205, "text": "Jean Dupont", "size": 10}, and optionally "font"
(Helvetica, Helvetica-Bold, Times-Roman, Courier) and "color" ("1F3864"). "top" is where the top of the text
goes; to write on a line or after a label, take that word's top and x1 from `words`. Use "X" to tick a box.
"""

import argparse
import json
import subprocess
import sys
import tempfile
from io import BytesIO

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, NameObject, TextStringObject

FIELD_TYPES = {"/Tx": "text", "/Ch": "choice", "/Sig": "signature"}
FONTS = {"Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Times-Roman", "Times-Bold", "Courier", "Courier-Bold"}
# The standard fonts that hold Latin text: drawn with WinAnsi, they have the accented letters French needs.
LATIN_FONTS = {
    f"/{family}{style}"
    for family, styles in (
        ("Helvetica", ("", "-Bold", "-Oblique", "-BoldOblique")),
        ("Courier", ("", "-Bold", "-Oblique", "-BoldOblique")),
        ("Times", ("-Roman", "-Bold", "-Italic", "-BoldItalic")),
    )
    for style in styles
}


def field_name(annotation) -> str:
    """A widget's fully qualified field name: its own name and its parents', joined by dots."""
    parts = []
    node = annotation
    while node is not None:
        if "/T" in node:
            parts.append(str(node["/T"]))
        node = node.get("/Parent")
        node = node.get_object() if node is not None else None
    return ".".join(reversed(parts))


def inherited(annotation, key):
    node = annotation
    while node is not None:
        if key in node:
            return node[key]
        node = node.get("/Parent")
        node = node.get_object() if node is not None else None
    return None


def widgets(page):
    """The page's form widgets, references resolved."""
    if "/Annots" not in page:
        return
    for ref in page["/Annots"]:
        annotation = ref.get_object()
        if annotation.get("/Subtype") == "/Widget":
            yield annotation


def look_of(annotation):
    """A widget's normal appearance: the drawing itself, or one for each state of a button. None without one."""
    appearance = annotation.get("/AP")
    normal = appearance.get_object().get("/N") if appearance is not None else None
    return normal.get_object() if normal is not None else None


def states_of(annotation) -> list:
    """The looks a widget has, by name (/Yes, /Off...)."""
    look = look_of(annotation)
    return list(look.keys()) if hasattr(look, "keys") else []


def turn_of(page) -> int:
    """How far the page is turned to be shown, in degrees: not at all when /Rotate is empty, or no quarter turn."""
    turn = page.rotation
    return turn % 360 if isinstance(turn, (int, float)) and turn % 90 == 0 else 0


def shown_at(page, x: float, y: float) -> tuple[float, float]:
    """Where a point of the page's own space shows, in points from the page's top-left corner. That space starts at the
    bottom-left of its box, wherever the box is, and /Rotate turns it."""
    box = page.mediabox
    right, up = x - float(box.left), y - float(box.bottom)
    width, height = float(box.width), float(box.height)
    turned = {0: (right, height - up), 90: (up, right), 180: (width - right, up), 270: (height - up, width - right)}
    return turned[turn_of(page)]


def list_fields(path: str) -> list:
    reader = PdfReader(path)
    fields = {}
    for number, page in enumerate(reader.pages, start=1):
        for annotation in widgets(page):
            name = field_name(annotation)
            kind = inherited(annotation, "/FT")
            flags = int(inherited(annotation, "/Ff") or 0)
            if kind == "/Btn":
                kind_name = "radio" if flags & (1 << 15) else "button" if flags & (1 << 16) else "checkbox"
            else:
                kind_name = FIELD_TYPES.get(kind, str(kind))
            x0, y0, x1, y1 = (float(v) for v in annotation["/Rect"])
            entry = fields.setdefault(
                name, {"name": name, "type": kind_name, "value": None, "page": number, "boxes": []}
            )
            value = field_of(annotation).get("/V")
            entry["value"] = None if value is None else str(value)
            sides, heights = zip(shown_at(page, x0, y0), shown_at(page, x1, y1), strict=True)
            entry["boxes"].append(
                {
                    "page": number,
                    "x0": round(min(sides), 1),
                    "top": round(min(heights), 1),
                    "x1": round(max(sides), 1),
                    "bottom": round(max(heights), 1),
                }
            )
            if kind == "/Btn":
                entry.setdefault("states", [])
                entry["states"] += [s for s in states_of(annotation) if s != "/Off" and s not in entry["states"]]
            options = inherited(annotation, "/Opt")
            if options is not None:
                entry["options"] = [str(o[1] if isinstance(o, list) else o) for o in options]
            label = inherited(annotation, "/TU")
            if label is not None:
                entry["label"] = str(label)
    xfa = "/AcroForm" in reader.trailer["/Root"] and "/XFA" in reader.trailer["/Root"]["/AcroForm"]
    if xfa:
        print(
            "note: this form also has an XFA layer; fill drops it so every viewer shows the values filled",
            file=sys.stderr,
        )
    return list(fields.values())


def field_of(annotation):
    """The field a widget belongs to: the widget itself when it carries the name, else its parent."""
    if "/T" in annotation or "/Parent" not in annotation:
        return annotation
    return annotation["/Parent"].get_object()


def latin_encoding(resources) -> None:
    """Give the standard Latin fonts of the form, or of one field's look, the WinAnsi encoding unless they have it or
    MacRoman. With none they read as Standard encoding, which has no accented letters, and qpdf cannot draw with a
    custom one (/Differences): either way it would draw "Élodie" as "?lodie". qpdf then redraws every text field from
    its value, so they all agree."""
    fonts = resources.get_object().get("/Font") if resources is not None else None
    if fonts is None:
        return
    for ref in fonts.get_object().values():
        font = ref.get_object()
        if font.get("/Subtype") != "/Type1" or font.get("/BaseFont") not in LATIN_FONTS:
            continue
        encoding = font.get("/Encoding")
        if encoding is None or encoding.get_object() not in ("/WinAnsiEncoding", "/MacRomanEncoding"):
            font[NameObject("/Encoding")] = NameObject("/WinAnsiEncoding")


def fill(path: str, values: dict, target: str, flatten: bool) -> None:
    reader = PdfReader(path)
    writer = PdfWriter(clone_from=reader)
    known = {f["name"]: f for f in list_fields(path)}
    unknown = [name for name in values if name not in known]
    if unknown:
        sys.exit(f"no such field(s): {', '.join(unknown)}. Run `fields` for the names.")
    texts, buttons = {}, {}
    for name, value in values.items():
        field = known[name]
        if field["type"] in ("checkbox", "radio"):
            states = field.get("states") or ["/Yes"]
            if value is True:
                value = states[0]
            elif value is False or value in (None, "", "/Off", "Off"):
                value = "/Off"
            elif not str(value).startswith("/"):
                value = "/" + str(value)
            if value != "/Off" and value not in states:
                sys.exit(f"{name} takes one of {states}, not {value}")
            buttons[name] = value
        else:
            texts[name] = value if isinstance(value, (str, list)) else str(value)
    acroform = writer._root_object.get("/AcroForm")
    if acroform is not None:
        acroform = acroform.get_object()
        if "/XFA" in acroform:
            del acroform["/XFA"]
        latin_encoding(acroform.get("/DR"))
    # Each value goes on its field, found by its full name: the field holds /V, and a button widget shows on (/AS) only
    # for its own state. Text and choice fields get their look drawn by qpdf below.
    for page in writer.pages:
        for annotation in widgets(page):
            name = field_name(annotation)
            field = field_of(annotation)
            if name in buttons:
                state = NameObject(buttons[name])
                field[NameObject("/V")] = state
                annotation[NameObject("/AS")] = state if state in states_of(annotation) else NameObject("/Off")
            elif name in texts:
                look = look_of(annotation)
                if look is not None:
                    latin_encoding(look.get("/Resources"))
                value = texts[name]
                field[NameObject("/V")] = (
                    ArrayObject(TextStringObject(str(v)) for v in value)
                    if isinstance(value, list)
                    else TextStringObject(value)
                )
    writer.set_need_appearances_writer(True)
    with tempfile.NamedTemporaryFile(suffix=".pdf") as filled:
        writer.write(filled)
        filled.flush()
        found = {f["name"]: f["value"] for f in list_fields(filled.name)}
        wanted = {**buttons, **{name: str(value) for name, value in texts.items() if not isinstance(value, list)}}
        unset = [name for name, value in wanted.items() if found.get(name) != value]
        if unset:
            sys.exit(f"these fields did not take their value: {', '.join(unset)}")
        # qpdf draws each field's look from its value, which every viewer then shows; --flatten also prints the looks
        # into the page and drops the fields. Exit 3 means warnings only.
        command = ["qpdf", "--generate-appearances", filled.name, target]
        if flatten:
            command.insert(2, "--flatten-annotations=all")
        done = subprocess.run(command, capture_output=True, text=True)
        if done.returncode not in (0, 3):
            sys.exit(f"qpdf could not finish the form: {done.stderr}")
    print(f"{len(values)} field(s) filled{' and flattened' if flatten else ''}: {target}")


def words(path: str, page_number: int, find: str | None) -> None:
    import pdfplumber

    with pdfplumber.open(path) as pdf:
        page = pdf.pages[page_number - 1]
        print(f"page {page_number}: {float(page.width):.0f} x {float(page.height):.0f} points")
        # The page's top-left corner, which pdfplumber counts from only when the page's box starts at 0, 0.
        left, above = page.bbox[:2]
        for word in page.extract_words(keep_blank_chars=False, use_text_flow=True):
            if find and find.lower() not in word["text"].lower():
                continue
            print(
                f"x0={word['x0'] - left:.1f} x1={word['x1'] - left:.1f} "
                f"top={word['top'] - above:.1f} bottom={word['bottom'] - above:.1f}  {word['text']}"
            )


def write(path: str, texts: list, target: str) -> None:
    from reportlab.pdfgen import canvas

    reader = PdfReader(path)
    writer = PdfWriter(clone_from=reader)
    by_page: dict[int, list] = {}
    for item in texts:
        by_page.setdefault(int(item["page"]), []).append(item)
    for number, items in sorted(by_page.items()):
        if not 1 <= number <= len(writer.pages):
            sys.exit(f"page {number} is not in this {len(writer.pages)}-page PDF")
        page = writer.pages[number - 1]
        box = page.mediabox
        width, height = float(box.width), float(box.height)
        layer = BytesIO()
        sheet = canvas.Canvas(layer, pagesize=(width, height))
        # Drawn as the page is shown (`shown_at`): from the corner that is at its bottom left, turned as it is.
        turn = turn_of(page)
        corner = {0: (0, 0), 90: (width, 0), 180: (width, height), 270: (0, height)}[turn]
        sheet.translate(float(box.left) + corner[0], float(box.bottom) + corner[1])
        sheet.rotate(turn)
        shown_height = width if turn in (90, 270) else height
        for item in items:
            font = item.get("font", "Helvetica")
            if font not in FONTS:
                sys.exit(f"font must be one of {sorted(FONTS)}")
            size = float(item.get("size", 10))
            color = item.get("color", "000000")
            sheet.setFillColorRGB(*(int(color[i : i + 2], 16) / 255 for i in (0, 2, 4)))
            sheet.setFont(font, size)
            # `top` is the top of the text; its baseline sits about 0.8 of the size lower.
            baseline = shown_height - float(item["top"]) - 0.8 * size
            for offset, line in enumerate(str(item["text"]).split("\n")):
                sheet.drawString(float(item["x"]), baseline - offset * size * 1.2, line)
        sheet.save()
        # Merging keeps only what is inside the layer's own box, which starts at 0,0 wherever the page's is.
        over = PdfReader(layer).pages[0]
        over.mediabox = over.cropbox = box
        page.merge_page(over)
    with open(target, "wb") as out:
        writer.write(out)
    print(f"{len(texts)} text(s) written: {target}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("fields")
    one.add_argument("form")
    two = commands.add_parser("fill")
    two.add_argument("form")
    two.add_argument("values")
    two.add_argument("target")
    two.add_argument("--flatten", action="store_true")
    three = commands.add_parser("words")
    three.add_argument("form")
    three.add_argument("--page", type=int, default=1)
    three.add_argument("--find")
    four = commands.add_parser("write")
    four.add_argument("form")
    four.add_argument("texts")
    four.add_argument("target")
    args = parser.parse_args()

    if args.command == "fields":
        print(json.dumps(list_fields(args.form), ensure_ascii=False, indent=1))
    elif args.command == "fill":
        with open(args.values, encoding="utf-8") as source:
            fill(args.form, json.load(source), args.target, args.flatten)
    elif args.command == "words":
        words(args.form, args.page, args.find)
    else:
        with open(args.texts, encoding="utf-8") as source:
            write(args.form, json.load(source), args.target)


if __name__ == "__main__":
    main()
