"""What python-pptx makes long-winded, as functions to import in your own script:

    import sys
    sys.path.insert(0, "/opt/mamilou/skills/pptx/scripts")
    from pptx_helpers import *

Positions and sizes are python-pptx lengths (Inches(1), Cm(2), Pt(12)); colors are hex strings ("1F3864").
"""

import copy
from contextlib import suppress
from io import BytesIO

from PIL import Image, ImageOps, JpegImagePlugin
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

__all__ = [
    "add_box",
    "add_bullets",
    "add_picture_fit",
    "add_text",
    "delete_slide",
    "duplicate_slide",
    "layout",
    "move_slide",
    "remove_empty_placeholders",
    "set_background",
    "set_notes",
    "widescreen",
]

ORIENTATION = 0x0112  # the EXIF tag of how a photo is to be turned
RELATIONSHIPS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
ALIGN = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT, "justify": PP_ALIGN.JUSTIFY}
ANCHOR = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}


def widescreen(deck) -> None:
    """16:9, 13.33 x 7.5 inches, with the masters and layouts refitted. python-pptx's blank deck is 4:3, and changing
    only the size leaves every title and body placeholder at its 4:3 width. Placeholders, shapes, tables and charts
    stretch with the slide; pictures and groups keep their proportions and stay centred where they were, so a logo is
    never distorted. Call it before adding any slide."""
    factor_x = Inches(13.333) / deck.slide_width
    factor_y = Inches(7.5) / deck.slide_height
    deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
    for master in deck.slide_masters:
        for owner in (master, *master.slide_layouts):
            for shape in owner.shapes:
                # Only shapes with a box of their own: a layout placeholder without one inherits the master's, refitted.
                if shape._element.xpath("./*/a:xfrm | ./p:xfrm") == []:
                    continue
                if shape.shape_type in (MSO_SHAPE_TYPE.PICTURE, MSO_SHAPE_TYPE.GROUP) and not shape.is_placeholder:
                    scale = min(factor_x, factor_y)
                    centre_x = (shape.left + shape.width / 2) * factor_x
                    centre_y = (shape.top + shape.height / 2) * factor_y
                    shape.width, shape.height = int(shape.width * scale), int(shape.height * scale)
                    shape.left, shape.top = int(centre_x - shape.width / 2), int(centre_y - shape.height / 2)
                else:
                    shape.left, shape.width = int(shape.left * factor_x), int(shape.width * factor_x)
                    shape.top, shape.height = int(shape.top * factor_y), int(shape.height * factor_y)
                    # A table is drawn from its columns' widths, not its frame's.
                    if shape.has_table:
                        for column in shape.table.columns:
                            column.width = int(column.width * factor_x)


def layout(deck, name: str = "Blank"):
    """A slide layout by its name ("Blank", "Title Only", "Title Slide", or a template's own), from any master."""
    for master in deck.slide_masters:
        for candidate in master.slide_layouts:
            if candidate.name.lower() == name.lower():
                return candidate
    names = [layout.name for m in deck.slide_masters for layout in m.slide_layouts]
    raise KeyError(f"no layout named {name!r}; the deck has {names}")


def set_background(slide, color: str) -> None:
    """A plain background color for one slide."""
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor.from_string(color)


def _style(run, size, bold, italic, color, font) -> None:
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    if font:
        run.font.name = font


def add_text(
    slide,
    text,
    left,
    top,
    width,
    height,
    size=18,
    bold=False,
    italic=False,
    color="222222",
    font=None,
    align="left",
    anchor="top",
    line_spacing=1.1,
    margin=Inches(0),
):
    """A text box. `text` is a string, a list of strings (one paragraph each), or a list of (text, {overrides})
    pairs, such as [("Big number", {"size": 54, "bold": True}), ("what it means", {"size": 14})]. Words wrap inside
    the box, and the box does not grow: size it for its text, then check the render. Margin 0 lines the text up
    with shapes at the same left."""
    box = slide.shapes.add_textbox(left, top, width, height)
    frame = box.text_frame
    frame.word_wrap = True
    frame.vertical_anchor = ANCHOR[anchor]
    frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = margin
    items = [text] if isinstance(text, str) else list(text)
    for index, item in enumerate(items):
        words, overrides = (item, {}) if isinstance(item, str) else item
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        paragraph.alignment = ALIGN[overrides.get("align", align)]
        paragraph.line_spacing = line_spacing
        if "space_after" in overrides:
            paragraph.space_after = Pt(overrides["space_after"])
        run = paragraph.add_run()
        run.text = words
        _style(
            run,
            overrides.get("size", size),
            overrides.get("bold", bold),
            overrides.get("italic", italic),
            overrides.get("color", color),
            overrides.get("font", font),
        )
    return box


def add_bullets(
    slide,
    items,
    left,
    top,
    width,
    height,
    size=18,
    color="222222",
    font=None,
    bullet="•",
    bullet_color=None,
    space_after=8,
):
    """A bulleted list in a text box. Each item is a string, or (text, level) for a sub-point (level 1, 2).
    Real bullets with a hanging indent, never a typed "•"."""
    box = slide.shapes.add_textbox(left, top, width, height)
    frame = box.text_frame
    frame.word_wrap = True
    frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = Inches(0)
    for index, item in enumerate(items):
        words, level = (item, 0) if isinstance(item, str) else item
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        paragraph.space_after = Pt(space_after)
        indent = Emu(int(Pt(size) * 1.2))
        properties = paragraph._p.get_or_add_pPr()
        properties.set("marL", str(int(indent * (level + 1))))
        properties.set("indent", str(-int(indent)))
        if bullet_color:
            tint = properties.makeelement(qn("a:buClr"), {})
            srgb = tint.makeelement(qn("a:srgbClr"), {"val": bullet_color})
            tint.append(srgb)
            properties.append(tint)
        mark = properties.makeelement(qn("a:buChar"), {"char": bullet if level == 0 else "–"})
        properties.append(mark)
        run = paragraph.add_run()
        run.text = words
        _style(run, size - 2 * level, False, False, color, font)
    return box


def add_box(slide, left, top, width, height, fill="F2F2F2", line=None, rounded=False, shadow=False):
    """A plain rectangle (rounded with rounded=True): a card behind text, a colour block, a divider. No outline
    unless `line` is a color, and no shadow unless asked."""
    shape = slide.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE if rounded else MSO_SHAPE.RECTANGLE, left, top, width, height
    )
    if rounded:
        shape.adjustments[0] = 0.08
    if fill:
        shape.fill.solid()
        shape.fill.fore_color.rgb = RGBColor.from_string(fill)
    else:
        shape.fill.background()
    if line:
        shape.line.color.rgb = RGBColor.from_string(line)
        shape.line.width = Pt(1)
    else:
        shape.line.fill.background()
    if not shadow:
        # PowerPoint drops the theme's shadow for an empty effect list; LibreOffice needs the style to point at none.
        properties = shape._element.spPr
        properties.append(properties.makeelement(qn("a:effectLst"), {}))
        for reference in shape._element.iter(qn("a:effectRef")):
            reference.set("idx", "0")
    shape.text_frame.text = ""
    return shape


def _upright(path):
    """What to put in the deck for the picture at `path`, and its size: the file itself or, for one stored on its side
    or that holds a second picture, a copy upright and alone, of the same quality and colours. A file cut short has no
    copy: PowerPoint shows what there is of it."""
    with Image.open(path) as image:
        photo = image.format in ("JPEG", "MPO")
        if image.format == "MPO" or image.getexif().get(ORIENTATION, 1) != 1:
            kept = {"icc_profile": image.info.get("icc_profile")}
            if photo:
                kept |= {"qtables": image.quantization, "subsampling": JpegImagePlugin.get_sampling(image)}
            with suppress(OSError):
                upright = ImageOps.exif_transpose(image)
                copied = BytesIO()
                upright.save(copied, "JPEG" if photo else image.format, **kept)
                return copied, upright.size
        return str(path), image.size


def add_picture_fit(slide, path, left, top, width, height, mode="contain"):
    """A picture fitted to a box without stretching it: "contain" shows all of it, centred in the box; "cover" fills
    the box and crops what overflows, centred. A photo its phone stored on its side is turned upright, since PowerPoint
    shows it as stored, and one that holds a second picture (MPO) goes in without it, since python-pptx refuses it."""
    source, size = _upright(path)
    ratio = size[0] / size[1]
    box_ratio = width / height
    if mode == "contain":
        if ratio > box_ratio:
            w, h = width, int(width / ratio)
        else:
            w, h = int(height * ratio), height
        return slide.shapes.add_picture(source, left + (width - w) // 2, top + (height - h) // 2, w, h)
    picture = slide.shapes.add_picture(source, left, top, width, height)
    if ratio > box_ratio:
        excess = 1 - box_ratio / ratio
        picture.crop_left = picture.crop_right = excess / 2
    else:
        excess = 1 - ratio / box_ratio
        picture.crop_top = picture.crop_bottom = excess / 2
    return picture


def set_notes(slide, text: str) -> None:
    """Speaker notes, shown to the presenter only."""
    slide.notes_slide.notes_text_frame.text = text


def remove_empty_placeholders(slide) -> int:
    """Delete the slide's placeholders that hold no text, picture or table. PowerPoint shows each as a "Click to
    add text" box. Returns how many went."""
    removed = 0
    for shape in list(slide.placeholders):
        if shape.has_text_frame and not shape.text_frame.text.strip():
            shape._element.getparent().remove(shape._element)
            removed += 1
    return removed


def delete_slide(deck, index: int) -> None:
    """Remove slide `index` (from 0), and its link to the deck."""
    ids = deck.slides._sldIdLst
    entry = ids[index]
    deck.part.drop_rel(entry.get(qn("r:id")))
    ids.remove(entry)


def move_slide(deck, old: int, new: int) -> None:
    """Move slide `old` to position `new` (both from 0)."""
    ids = deck.slides._sldIdLst
    entry = ids[old]
    ids.remove(entry)
    ids.insert(new, entry)


def duplicate_slide(deck, index: int):
    """A copy of slide `index`, with the same layout, shapes and pictures, added at the end (move_slide places it).
    Charts and embedded files in the copy still point at the original's data."""
    source = deck.slides[index]
    copy_slide = deck.slides.add_slide(source.slide_layout)
    for shape in list(copy_slide.shapes):
        shape._element.getparent().remove(shape._element)
    renamed = {}
    for key, rel in source.part.rels.items():
        if "notesSlide" in rel.reltype or "slideLayout" in rel.reltype:
            continue
        if rel.is_external:
            renamed[key] = copy_slide.part.relate_to(rel.target_ref, rel.reltype, is_external=True)
        else:
            renamed[key] = copy_slide.part.relate_to(rel.target_part, rel.reltype)

    def copied(element):
        """A copy of `element` whose links (a picture's r:embed, a diagram's r:dm...) go by the new slide's names."""
        clone = copy.deepcopy(element)
        for node in clone.iter():
            for name, value in node.attrib.items():
                if name.startswith(RELATIONSHIPS) and value in renamed:
                    node.set(name, renamed[value])
        return clone

    for element in source.shapes._spTree.iterchildren():
        if element.tag not in (qn("p:nvGrpSpPr"), qn("p:grpSpPr")):
            copy_slide.shapes._spTree.append(copied(element))
    background = source._element.cSld.bg
    if background is not None:
        copy_slide._element.cSld.insert(0, copied(background))
    return copy_slide
