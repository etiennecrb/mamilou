---
name: docx
description: Create, read and edit Word documents (.docx, and .doc or .odt once converted). Use whenever a Word file is attached or wanted, such as a letter, CV, report, certificate, form, contract or template; to pull text or tables out of one; to change its wording while keeping its look; to add comments or tracked changes for someone to review; or to turn notes or Markdown into a formatted document.
compatibility: Needs the assistant's computer, with python-docx, pandoc and LibreOffice, as the Sprite's bootstrap installs them.
metadata:
  mamilou-needs: computer
---

# Word documents

Its scripts are in `/opt/mamilou/skills/docx/scripts/`: run them by their full path, `python3 /opt/mamilou/skills/docx/scripts/<script>.py`. Below they are written from the skill's folder, as `scripts/<script>.py`. Work on copies in your directory; leave the attachment itself as it came.

## Read one

- Plain text, with tables and tracked changes: `pandoc --track-changes=all -t markdown FILE.docx`. Insertions, deletions and comments show as `[...]{.insertion}`, `{.deletion}` and `{.comment-start}` spans.
- Its structure, to plan edits: `python3 scripts/docx_inspect.py FILE.docx`. It prints the page setup, then each paragraph as `[p12] (Style) text` and each table cell as `[t3 r1 c2]`, with `{+inserted+}` and `{-deleted-}` text, then headers, footers and comments. `[p12]` is `doc.paragraphs[12]` in python-docx and `[t3]` is `doc.tables[3]`.
- A `.doc`, `.odt` or `.rtf` file: convert it first with `soffice --headless --convert-to docx FILE.doc`.

## Make one

Choose the route by how much layout matters.

**Mostly text** (notes, a summary, an article): write Markdown and convert it with `pandoc notes.md -o notes.docx`. Headings, lists, tables, links, footnotes and images come out as real Word styles. For a house style, give pandoc a reference document: either the person's own `.docx`, or pandoc's default (`pandoc -o ref.docx --print-default-data-file reference.docx`) with its styles changed in python-docx. Then run `pandoc notes.md --reference-doc ref.docx -o notes.docx`.

**Layout matters** (a letter, CV, invoice, form, certificate): write a python-docx script. `scripts/docx_helpers.py` covers what python-docx has no call for:

```python
import sys

sys.path.insert(0, "/opt/mamilou/skills/docx/scripts")
from docx import Document
from docx.shared import Pt, Cm
from docx_helpers import (
    use_a4,
    set_fonts,
    add_page_numbers,
    add_hyperlink,
    add_table_of_contents,
    shade_cell,
    set_column_widths,
    repeat_header_row,
    keep_row_together,
    add_field,
)

doc = Document()
use_a4(doc.sections[0], margin_cm=2.0)  # python-docx starts on US Letter
set_fonts(doc, body="Calibri", headings="Cambria", size=11, heading_color="1F3864")
doc.add_heading("Compte rendu", level=1)
doc.add_paragraph("Premier point", style="List Bullet")
add_page_numbers(doc.sections[0], "Page {PAGE} sur {NUMPAGES}")
doc.save("compte-rendu.docx")
```

Things to get right:

- **Paper and language.** Use A4 (`use_a4`) unless the person is in North America. Write dates, numbers and currency as the person's language does: "24 octobre 2026" and "1 250,00 €" in French.
- **Fonts.** Calibri, Cambria, Arial, Times New Roman and Courier New are safe. Every computer that opens the file has them, and the renderer here has metric-compatible copies, so what you check is what they get. Other fonts may be substituted.
- **Styles, not direct formatting.** Use `Heading 1`–`3` for headings (a table of contents and the navigation pane depend on them), `List Bullet` and `List Number` (`List Bullet 2` to nest) for lists, and change a style once rather than every paragraph. Never type "•" or "1." yourself.
- **Spacing.** Use `paragraph_format.space_before` / `space_after` (in `Pt`), never empty paragraphs. Start a new page with `doc.add_page_break()`, and keep a heading with its text with `paragraph_format.keep_with_next = True`.
- **Tables.** Use `doc.add_table(rows, cols, style="Table Grid")`, then `set_column_widths(table, [4, 9, 3])` in cm (Word and LibreOffice read widths from different places, and this sets both). Add `shade_cell(cell, "D9E2F3")` for a header row, `repeat_header_row(table.rows[0])` for a table that runs over pages, and `cell.merge(other)` to merge. Right-align amounts: `cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT`.
- **Pictures.** Use `doc.add_picture("photo.jpg", width=Cm(12))`, and give only one dimension so the proportions hold. Convert `.heic` photos first with `heif-convert`.
- **Headers and footers.** Write to `section.header.paragraphs[0]` and `section.footer`. Use `section.different_first_page_header_footer = True` for a cover page without them. Fields such as page numbers or the date go in with `add_field(paragraph, 'DATE \@ "d MMMM yyyy"')`.
- **Links.** `add_hyperlink(paragraph, url, text)` adds one. A table of contents is `add_table_of_contents(paragraph)`. It stays a placeholder until filled, so run `python3 scripts/update_fields.py FILE.docx` as the very last step: LibreOffice fills it in, with page numbers, and rewrites the file.
- **Landscape.** Use `use_a4(section, landscape=True)`. To mix orientations, add a section with `doc.add_section(WD_SECTION.NEW_PAGE)` and set that one alone.

## Change one

Keep the person's document as it is everywhere you were not asked to change it: same styles, fonts, numbering, headers.

- **Wording.** `python3 scripts/docx_replace.py IN.docx OUT.docx --replace "old text" "new text" [--replace ...]`. Word cuts sentences into many runs, so `run.text` rarely holds a whole phrase. This script matches across them, in tables, text boxes, headers and footers, and gives the new text the formatting of the text it replaces. It prints a count per pair and exits 1 if a phrase was not found. Check the count: a phrase found more often than you meant was replaced everywhere, so use a longer, unique phrase.
- **Tracked changes,** when someone will review the edits (a contract, a letter going back to its author): add `--track --author "{assistant}"`, or the person's own name when they want the changes on them. Each change then appears in Word as a deletion and an insertion, ready to accept or reject. An empty new text deletes.
- **Comments:** `doc.add_comment(paragraph.runs[0], text="…", author="{assistant}")` (python-docx 1.2) anchors a comment to those runs.
- **Structure** (add a paragraph, fill a table, insert a picture): use python-docx on the opened document. `paragraph.insert_paragraph_before("…", style=…)` places new text, and copying an existing paragraph's `style` keeps it consistent. Assigning `paragraph.text` wipes its runs' formatting, so change `run.text` instead or use `docx_replace.py`.
- **A clean copy of a reviewed document:** `python3 scripts/update_fields.py IN.docx OUT.docx --accept-changes` accepts every tracked change, as Word's "Accept All" does (`--reject-changes` rejects them). Avoid `pandoc --track-changes=accept`, which rebuilds the document and loses its formatting.
- **A form with blanks or underscores to fill:** replace each blank with `docx_replace.py`, then render it to check the lines still line up.

## Check before handing it over

1. `python3 scripts/render.py OUT.docx` turns the pages into images (in `render-OUT/`) and prints their paths. Look at every page with `read`, if you can see images. Check for text running off the page, tables wider than the margins, a heading alone at the bottom of a page, an empty last page, and leftover placeholder text such as "Lorem" or "[Name]".
2. For text checks, `pdftotext -layout render-OUT/OUT.pdf -` reads what was rendered.
3. Fix the script and rebuild rather than patching the file by hand, then hand the document over with `create_artifact`.
