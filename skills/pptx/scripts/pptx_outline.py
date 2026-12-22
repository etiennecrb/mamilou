#!/usr/bin/env python3
"""Show what a PowerPoint deck holds, slide by slide, to read it or to plan changes.

    pptx_outline.py DECK.pptx [--slides 2-5] [--layouts]

For each slide: its number, layout and whether it is hidden, then each shape with its id, name, kind and position
in cm (left, top, width x height), and its text, indented by level; table cells; then the speaker notes. Empty
placeholders are flagged: PowerPoint shows them as "Click to add text" boxes, so a finished deck should have none.
--layouts also lists the slide layouts the deck's masters offer, to build new slides from.
"""

import argparse

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.util import Emu


def cm(value) -> str:
    return "?" if value is None else f"{Emu(value).cm:.1f}"


def named(kind: str, read) -> str:
    """`kind` with the type `read` gives, or alone when python-pptx has no name for it (a 3-D pie, a line drawn as a
    shape)."""
    try:
        return f"{kind} {read().name.lower()}"
    except (AttributeError, LookupError, NotImplementedError, ValueError):
        return kind


def kind_of(shape) -> str:
    if shape.is_placeholder:
        return f"placeholder {shape.placeholder_format.type.name.lower()}"
    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
        return "picture"
    if shape.has_chart:
        return named("chart", lambda: shape.chart.chart_type)
    if shape.has_table:
        return "table"
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        return "group"
    if shape.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE:
        return named("shape", lambda: shape.auto_shape_type)
    return (shape.shape_type.name.lower() if shape.shape_type else "shape").replace("_", " ")


def show(shape, indent: str) -> None:
    place = f"{cm(shape.left)},{cm(shape.top)} {cm(shape.width)}x{cm(shape.height)}"
    empty = shape.is_placeholder and shape.has_text_frame and not shape.text_frame.text.strip()
    flag = "  EMPTY placeholder" if empty else ""
    print(f"{indent}#{shape.shape_id} {shape.name!r} ({kind_of(shape)}) at {place}{flag}")
    if shape.has_text_frame:
        for paragraph in shape.text_frame.paragraphs:
            text = "".join(run.text for run in paragraph.runs) or paragraph.text
            if text.strip():
                print(f"{indent}    {'  ' * paragraph.level}{text}")
    if shape.has_table:
        for r, row in enumerate(shape.table.rows):
            cells = [cell.text.replace("\n", " / ") for cell in row.cells]
            print(f"{indent}    r{r}: " + " | ".join(cells))
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        for child in shape.shapes:
            show(child, indent + "    ")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--slides", help="a slide or a range, such as 3 or 2-5")
    parser.add_argument("--layouts", action="store_true", help="list the layouts the deck offers")
    args = parser.parse_args()
    deck = Presentation(args.file)
    width, height = deck.slide_width, deck.slide_height
    print(f"{len(deck.slides)} slides, {cm(width)} x {cm(height)} cm ({width / height:.2f}:1)")
    if args.layouts:
        for m, master in enumerate(deck.slide_masters):
            for n, layout in enumerate(master.slide_layouts):
                holders = ", ".join(p.placeholder_format.type.name.lower() for p in layout.placeholders)
                print(f"  layout [{m}][{n}] {layout.name!r}: {holders or 'no placeholders'}")
    first, last = 1, len(deck.slides)
    if args.slides:
        start, _, end = args.slides.partition("-")
        first, last = int(start), int(end or start)
    for number, slide in enumerate(deck.slides, start=1):
        if not first <= number <= last:
            continue
        hidden = " hidden" if slide._element.get("show") == "0" else ""
        print(f"\nslide {number} (layout {slide.slide_layout.name!r}){hidden}")
        for shape in slide.shapes:
            show(shape, "  ")
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                print("  notes: " + notes.replace("\n", " / "))


if __name__ == "__main__":
    main()
