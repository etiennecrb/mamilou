#!/usr/bin/env python3
"""Show a Word document's structure: page setup, then every paragraph and table in order, with its index and style,
then the headers, footers and comments.

    docx_inspect.py FILE.docx [--from N] [--to M]

Paragraphs read [p12] (Heading 1) text, tables [t3] followed by their rows. Tracked changes show inline as {+added+}
and {-deleted-}. Indexes count body paragraphs and tables separately, in reading order, as python-docx's
doc.paragraphs and doc.tables number them: [p12] is doc.paragraphs[12] and [t3] doc.tables[3]. Paragraphs in table
cells show under their table, as [t3 r1 c2].
"""

import argparse
import sys

from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph

W_P = qn("w:p")
W_TABS = qn("w:tabs")


def text_of(p) -> str:
    """A paragraph element's text in reading order, tracked changes marked, nested text boxes left out."""
    parts = []
    for node in p.iter(qn("w:t"), qn("w:delText"), qn("w:tab"), qn("w:br"), qn("w:cr")):
        owner = next(node.iterancestors(W_P), None)
        # A w:tab in w:tabs is one of the paragraph's tab stops.
        if owner is not p or node.getparent().tag == W_TABS:
            continue
        tag = node.tag
        if tag == qn("w:t"):
            within = {ancestor.tag for ancestor in node.iterancestors()}
            text = node.text or ""
            if qn("w:moveFrom") in within:
                parts.append(f"{{-{text}-}}")
            elif within & {qn("w:ins"), qn("w:moveTo")}:
                parts.append(f"{{+{text}+}}")
            else:
                parts.append(text)
        elif tag == qn("w:delText"):
            parts.append(f"{{-{node.text or ''}-}}")
        elif tag == qn("w:tab"):
            parts.append("\t")
        else:
            parts.append("\n")
    return "".join(parts).replace("+}{+", "").replace("-}{-", "")


def describe(paragraph: Paragraph) -> str:
    style = paragraph.style.name if paragraph.style is not None else "?"
    text = text_of(paragraph._p)
    extra = []
    if paragraph._p.find(qn("w:pPr") + "/" + qn("w:numPr")) is not None:
        extra.append("list")
    if paragraph._p.findall(".//" + qn("w:drawing")):
        extra.append("picture")
    if paragraph._p.findall(".//" + qn("w:commentRangeStart")):
        extra.append("comment")
    marks = f" [{', '.join(extra)}]" if extra else ""
    return f"({style}){marks} {text}" if text else f"({style}){marks}"


def cm(length) -> str:
    return "?" if length is None else f"{length.cm:.1f}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--from", dest="start", type=int, default=0, help="first paragraph index to show")
    parser.add_argument("--to", dest="end", type=int, default=sys.maxsize, help="last paragraph index to show")
    args = parser.parse_args()
    doc = Document(args.file)

    for number, section in enumerate(doc.sections):
        orientation = (
            "landscape"
            if section.page_width and section.page_height and section.page_width > section.page_height
            else "portrait"
        )
        print(
            f"section {number}: {cm(section.page_width)} x {cm(section.page_height)} cm, {orientation}, margins "
            f"{cm(section.top_margin)} {cm(section.right_margin)} "
            f"{cm(section.bottom_margin)} {cm(section.left_margin)} cm"
        )
    print()

    p_index = t_index = 0
    for block in doc.iter_inner_content():
        if isinstance(block, Paragraph):
            if args.start <= p_index <= args.end:
                print(f"[p{p_index}] {describe(block)}")
            p_index += 1
        elif isinstance(block, Table):
            if args.start <= p_index <= args.end:
                rows = len(block.rows)
                columns = len(block.columns)
                style = block.style.name if block.style is not None else "no style"
                print(f"[t{t_index}] table {rows} x {columns} ({style})")
                for r, row in enumerate(block.rows):
                    for c, cell in enumerate(row.cells):
                        for paragraph in cell.paragraphs:
                            line = describe(paragraph)
                            if text_of(paragraph._p):
                                print(f"  [t{t_index} r{r} c{c}] {line}")
            t_index += 1

    for number, section in enumerate(doc.sections):
        for label, part in (
            ("header", section.header),
            ("first-page header", section.first_page_header),
            ("even-page header", section.even_page_header),
            ("footer", section.footer),
            ("first-page footer", section.first_page_footer),
            ("even-page footer", section.even_page_footer),
        ):
            if part.is_linked_to_previous:
                continue
            lines = [text_of(p._p) for p in part.paragraphs if text_of(p._p)]
            fields = [i.text for i in part._element.iter(qn("w:instrText")) if i.text]
            fields += [f.get(qn("w:instr")) for f in part._element.iter(qn("w:fldSimple"))]
            if lines or fields:
                shown = " | ".join(lines)
                print(
                    f"section {number} {label}: {shown}"
                    + (f"  fields: {', '.join(f.strip() for f in fields)}" if fields else "")
                )

    comments = list(doc.comments) if hasattr(doc, "comments") else []
    for comment in comments:
        print(f"comment {comment.comment_id} by {comment.author}: {comment.text}")


if __name__ == "__main__":
    main()
