---
name: pdf
description: Read, fill in, assemble and create PDF files. Use whenever a PDF is attached or wanted, such as a bill, statement, payslip, tax notice, contract, ticket, school or administrative form, or scanned letter; to pull out its text or tables; to read a scan; to fill in a form, fillable or printed; to merge, split, reorder, rotate, compress, unlock or protect pages; to turn photos into a PDF; or to produce a well laid-out PDF such as a letter, invoice, CV or report.
compatibility: Needs the assistant's computer, with poppler, qpdf, pdfplumber, pypdf, ocrmypdf, Ghostscript and WeasyPrint, as the Sprite's bootstrap installs them.
metadata:
  mamilou-needs: computer
---

# PDF files

Its scripts are in `/opt/mamilou/skills/pdf/scripts/`: run them by their full path, `python3 /opt/mamilou/skills/pdf/scripts/<script>.py`. Below they are written from the skill's folder, as `scripts/<script>.py`. Work on copies in your directory; leave the attachment itself as it came. Page numbers start at 1 everywhere below.

## Read one

- **Size and kind:** `pdfinfo FILE.pdf` gives the page count, the page size, whether the file is encrypted, and whether it has a form.
- **Text:** `pdftotext -layout FILE.pdf -` prints it with columns kept; add `-f 3 -l 5` for some pages. Read long documents a few pages at a time rather than all at once.
- **Tables:** `python3 scripts/pdf_tables.py FILE.pdf [--pages 2-3] [--csv tables/]` prints each table as rows. It follows the page's ruling lines, and the alignment of words where there are none. When numbers come out cut in two ("35," | "00 €"), give the columns' edges yourself: run `python3 scripts/pdf_form.py words FILE.pdf --page 2` to see each word's x0 and x1 in points, then `--columns 60,280,360,450,540 --between 130,400`. Check totals against the document's own total before using the numbers.
- **A scan or a photo of a page** has no text: `pdftotext` prints nothing, or almost nothing. Run `ocrmypdf -l fra+eng --skip-text FILE.pdf searchable.pdf` (a few seconds a page) and read `searchable.pdf`. The result is also a better file to hand back, since its text can be searched and copied. For a single image, `tesseract photo.jpg - -l fra+eng` prints its text. OCR misreads: check names, amounts and dates against the page image.
- **Look at a page** when layout matters (a form, a chart, a signature, a stamp): `python3 scripts/render.py FILE.pdf --pages 2` writes `render-FILE/page-2.png` and prints its path, for `read`. Use `--dpi 150` to read small print.

## Pages and files

qpdf does all of this without touching the content:

```bash
qpdf --empty --pages a.pdf b.pdf c.pdf -- all.pdf             # merge, in this order
qpdf in.pdf --pages . 1-3,7,9-z -- out.pdf                    # keep pages 1 to 3, 7, and 9 to the end
qpdf in.pdf --pages . 3,1,2 -- out.pdf                        # reorder
qpdf --empty --pages a.pdf 1 b.pdf 2-4 -- out.pdf             # pick pages from several files
qpdf in.pdf out.pdf --rotate=+90:2,4                          # rotate pages 2 and 4 clockwise
qpdf --split-pages in.pdf page-%d.pdf                         # one file per page
qpdf --decrypt --password='…' in.pdf out.pdf                  # remove a password the person gave you
qpdf --encrypt --user-password='…' --owner-password='…' --bits=256 -- in.pdf out.pdf
```

- **Photos to PDF:** `img2pdf --pagesize A4 --fit into p1.jpg p2.jpg -o scans.pdf` keeps the images exactly as they are. Convert `.heic` with `heif-convert` first, and run `ocrmypdf` on the result if the text should be searchable.
- **Too big to send:** `gs -q -sDEVICE=pdfwrite -dPDFSETTINGS=/ebook -dNOPAUSE -dBATCH -sOutputFile=small.pdf in.pdf` re-encodes the images (`/screen` is smaller still, `/printer` keeps more). Compare the sizes and keep the original if nothing was gained.
- Never remove a password the person did not give you, and never strip security from a document that is not theirs.

## Fill in a form

1. `python3 scripts/pdf_form.py fields FORM.pdf` lists the fillable fields: name, type, current value, page and box, plus the `states` that tick a checkbox or radio button and the `options` of a list. If it prints `[]`, the form is printed blanks only: go to step 4.
2. Work out which field is which from its `label`, its name and its box position, comparing with the rendered page. Field names such as `Text12` say nothing on their own. Ask the person for anything you do not know rather than guessing: an identity number, a date, a signature.
3. Write the values as JSON, then fill:

   ```bash
   python3 scripts/pdf_form.py fill FORM.pdf values.json filled.pdf            # still editable
   python3 scripts/pdf_form.py fill FORM.pdf values.json final.pdf --flatten   # values baked into the page
   ```

   In `values.json`, text fields take text, a checkbox takes `true` or `false`, and a radio group or a list takes one of its listed states or options: `{"nom": "Dupont", "majeur": true, "situation": "/Marie"}`. Flatten only a finished form that is ready to send.
4. **Printed forms with blanks or boxes to tick:** find where to write with `python3 scripts/pdf_form.py words FORM.pdf --page 1 --find Nom`. It gives each word's `x0`, `x1`, `top` and `bottom` in points from the top-left. To write after a label, use its `top` and an `x` a few points past its `x1`. Then write:

   ```bash
   python3 scripts/pdf_form.py write FORM.pdf texts.json filled.pdf
   ```

   with `texts.json` like `[{"page": 1, "x": 120, "top": 205, "text": "Jean Dupont", "size": 10}, {"page": 1, "x": 63, "top": 412, "text": "X"}]` (optional `font`: Helvetica, Helvetica-Bold, Times-Roman, Courier; `color`: "1F3864"; `\n` for a second line).
5. **Always render the filled pages and look** (`render.py --pages N --dpi 110`): text sitting on its line and inside its box, ticks in the right boxes, nothing overlapping the printed words. Adjust `x`/`top` and run `write` again on the original form, not on the already filled one.

A handwritten signature cannot be made up. Leave the signature space empty, or place an image the person sent you of their own signature, using reportlab's `drawImage` on an overlay as `write` does.

## Make one

Write HTML and CSS, and turn them into a PDF with WeasyPrint: `weasyprint letter.html letter.pdf`, or in Python `from weasyprint import HTML; HTML("letter.html").write_pdf("letter.pdf")`. CSS gives full control of the page:

```css
@page { size: A4; margin: 2cm 2cm 2.5cm;
        @bottom-center { content: "Page " counter(page) " / " counter(pages); font-size: 9pt; color: #666; } }
body { font-family: "Liberation Sans", Arial, sans-serif; font-size: 11pt; line-height: 1.4; color: #222; }
h1 { font-size: 20pt; color: #1F3864; margin: 0 0 12pt; }
table { width: 100%; border-collapse: collapse; } td, th { padding: 4pt 6pt; border-bottom: 0.5pt solid #ccc; }
td.amount { text-align: right; }
h2, tr { break-inside: avoid; } h2 { break-after: avoid; }
```

- The fonts installed are Liberation Sans, Serif and Mono (Arial, Times and Courier sizes), Carlito (Calibri) and Caladea (Cambria). Name one of them first in `font-family`.
- Pictures are `<img src="photo.jpg" style="width: 8cm">` with paths relative to the HTML file. Charts are matplotlib figures saved as SVG (`plt.savefig("chart.svg")`) and included the same way, so they stay sharp.
- A letter needs the sender and the recipient in their usual places (in France, the recipient on the right, the place and date above the subject), and a signature line.
- From Markdown: `pandoc notes.md -s -o notes.pdf --pdf-engine=weasyprint --css style.css --metadata title="…"`.
- From a Word, Excel or PowerPoint file: `soffice --headless --convert-to pdf FILE.docx`.

## Check before handing it over

Render every page you made or changed (`python3 scripts/render.py OUT.pdf`) and look at it: no text cut at a page break, no table row split awkwardly, no blank last page, nothing off the margins. Confirm `pdfinfo` shows the page count you expect, and `pdftotext` the text. Then hand it over with `create_artifact`.
