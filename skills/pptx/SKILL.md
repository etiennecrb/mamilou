---
name: pptx
description: Create, read and edit PowerPoint presentations (.pptx, and .ppt or .odp once converted). Use whenever a deck or slides are attached or wanted, such as a talk, a school or club presentation, a project pitch, a photo slideshow, a family event or a training session; to pull a deck's text, notes or figures out; or to change a deck's wording, slides, pictures or charts while keeping its design.
compatibility: Needs the assistant's computer, with python-pptx and LibreOffice, as the Sprite's bootstrap installs them.
metadata:
  mamilou-needs: computer
---

# Presentations

Its scripts are in `/opt/mamilou/skills/pptx/scripts/`: run them by their full path, `python3 /opt/mamilou/skills/pptx/scripts/<script>.py`. Below they are written from the skill's folder, as `scripts/<script>.py`. Work on copies in your directory; leave the attachment itself as it came.

## Read one

- **Text, structure and notes:** `python3 scripts/pptx_outline.py DECK.pptx [--slides 2-5] [--layouts]`. Each slide shows its layout, each shape's id, name, kind and position in cm, the text by bullet level, table cells and speaker notes. `--layouts` lists the layouts the deck offers for new slides.
- **How it looks:** `python3 scripts/render.py DECK.pptx` writes one image per slide to `render-DECK/` and prints the paths; look at them with `read`.
- **.ppt or .odp:** convert it first with `soffice --headless --convert-to pptx FILE.ppt`. Figures inside a chart are in its data (`shape.chart.plots[0].categories`, `series.values`).

## Make one

Write the outline first: one message per slide, in a sentence, and the order that builds the story (opening, three or four points, a close). Only then write the python-pptx script, using `scripts/pptx_helpers.py`:

```python
import sys

sys.path.insert(0, "/opt/mamilou/skills/pptx/scripts")
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx_helpers import (
    widescreen,
    layout,
    set_background,
    add_text,
    add_bullets,
    add_box,
    add_picture_fit,
    set_notes,
    remove_empty_placeholders,
    delete_slide,
    move_slide,
    duplicate_slide,
)

deck = Presentation()
widescreen(deck)  # 16:9; python-pptx starts at 4:3
slide = deck.slides.add_slide(layout(deck, "Blank"))
set_background(slide, "1B3A4B")
add_text(
    slide,
    [("Vacances 2027", {"size": 44, "bold": True}), ("Trois idées", {"size": 22})],
    Inches(0.8),
    Inches(2.6),
    Inches(7),
    Inches(2),
    color="FFFFFF",
)
add_picture_fit(slide, "photo.jpg", Inches(8.5), 0, Inches(4.833), Inches(7.5), mode="cover")
set_notes(slide, "What to say on this slide.")
deck.save("vacances.pptx")
```

**A look that holds together:**

- Choose two or three colours that suit the subject (sea and sand for holidays, the club's own colours, deep green for a garden project), and use them everywhere. Add one neutral for text (`222222` on light, `FFFFFF` on dark) and one light tint for cards.
- Use one font for titles and one for text, from Calibri, Cambria, Arial, Times New Roman and Courier New. Every PowerPoint has them, and the renderer here has same-width copies, so the check below shows true line breaks. Other fonts are approximated, so leave them more room.
- Sizes: titles 36–44 pt, text 18–24 pt, captions and sources 12–14 pt; nothing under 12. Keep at least 0.5 in from every edge and the same gaps between blocks, and line things up on a few shared left edges.

**Slides people want to look at:**

- Each slide carries one idea, said in its title as a statement ("Le Portugal coûte 70 % de plus"), with at most five bullets of a line each. Anything longer belongs in the speaker notes.
- Vary the layouts: a big number with a short caption, two columns comparing, a photo filling half the slide, a chart, a short quote, three cards side by side (`add_box` behind `add_text`). A deck of identical title-and-bullets slides reads as a document.
- Charts are native, so the person can edit their data in PowerPoint: `slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, x, y, cx, cy, CategoryChartData())`. Turn on data labels (`chart.plots[0].has_data_labels = True`), turn off the legend for a single series, and colour the series with `series.format.fill`. Never paste a chart as a picture when the numbers are known.
- Tables use `slide.shapes.add_table(rows, cols, x, y, cx, cy).table`, with a few rows and large text. A big table belongs in a spreadsheet beside the deck.
- Photos go in with `add_picture_fit(..., mode="cover")` to fill a frame without stretching. Convert `.heic` first with `heif-convert`. A photo slideshow is one photo per slide, full bleed, with a short caption on a band or in a corner.
- Every element should carry something: drop decoration that does not, and let white space and a steady grid do the work. Keep paragraphs left-aligned, and never set text straight on a busy photo: put a solid or darkened band behind it.

**Placeholders and layouts.** Text boxes on the Blank layout give full control. When you use a layout's placeholders instead (`slide.shapes.title`, `slide.placeholders[idx]`), fill every one or call `remove_empty_placeholders(slide)`: PowerPoint shows an empty one as a "Click to add text" box.

## Change one, or build from the person's template

- Run `pptx_outline.py --layouts` and render the deck first, so you know its layouts, fonts and colours, and keep to them.
- New slides from their design: `deck.slides.add_slide(layout(deck, "their layout name"))`, then fill its placeholders. `duplicate_slide(deck, i)` copies a slide they made, pictures included, to fill in again. `move_slide(deck, old, new)` reorders and `delete_slide(deck, i)` removes, all counted from 0. Remove the template's sample slides at the end.
- Change wording at the run level so its formatting stays: `paragraph.runs[0].text = "…"`. Setting `text_frame.text` or `paragraph.text` resets the font, size and colour. When a phrase is split over several runs, put the paragraph's new text in its first run and empty the others.
- To replace a picture, add the new one with `add_picture_fit` at the old one's `left`, `top`, `width`, `height`, then remove the old shape (`shape._element.getparent().remove(shape._element)`).

## Check before handing it over

1. `python3 scripts/render.py OUT.pptx` and look at every slide, if you can see images. Check for text overflowing its box or the slide, shapes overlapping text, text too small or too faint for its background, misaligned edges, and a slide much denser than the rest.
2. `python3 scripts/pptx_outline.py OUT.pptx` should flag no `EMPTY placeholder`, and show no leftover template text ("Lorem", "Click to", "Title").
3. Fix the script and rebuild, then render only the slides you changed (`--pages 4-5`). Hand the deck over with `create_artifact`, and the PDF from `render-OUT/` too when the person will show it from a phone.
