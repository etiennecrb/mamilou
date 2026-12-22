#!/usr/bin/env python3
"""Pull the tables out of a PDF that has a text layer (not a scan: OCR it first).

    pdf_tables.py FILE.pdf [--pages 2-3] [--csv DIR] [--text] [--columns 60,280,360,450,540 [--between 130,300]]

Prints each table found as rows separated by " | ", headed by its page and number. With --csv, also writes each to
DIR/page<P>-table<N>.csv. Rows and columns come from the page's ruling lines where it has them, and from the
alignment of its words where it does not. Without vertical lines, a column of numbers of equal width can be cut
through its middle ("35," | "00 €"): then give the columns' edges yourself with --columns, x positions in points from
the page's left, the left edge of the first column to the right edge of the last (`pdf_form.py words` prints each
word's x0 and x1). Each line of text then becomes a row, each word going to the column its middle falls in, and
--between TOP,BOTTOM keeps only the lines between those heights (points from the page's top). --text prints the
pages' words laid out as on the page, to read a table by eye.
"""

import argparse
import csv
from pathlib import Path

import pdfplumber


def settings_for(page) -> dict:
    """Lines where the page draws them, aligned words where it does not."""
    vertical = any(edge["orientation"] == "v" for edge in page.edges)
    horizontal = any(edge["orientation"] == "h" for edge in page.edges)
    return {
        "vertical_strategy": "lines" if vertical else "text",
        "horizontal_strategy": "lines" if horizontal else "text",
        "snap_tolerance": 3,
        "join_tolerance": 3,
    }


def by_columns(page, edges: list, between) -> list:
    """One row per line of text, one cell per column, each word in the column its middle falls in. `edges` and `between`
    are counted from the page's top-left corner, as pdfplumber does only when the page's box starts at 0, 0."""
    left, above = page.bbox[:2]
    edges = [edge + left for edge in edges]
    between = [height + above for height in between or ()]
    lines: list[list[dict]] = []
    for word in sorted(page.extract_words(), key=lambda w: (round(w["top"]), w["x0"])):
        middle = (word["x0"] + word["x1"]) / 2
        if not edges[0] <= middle <= edges[-1]:
            continue
        if between and not between[0] <= word["top"] <= between[1]:
            continue
        if lines and abs(lines[-1][0]["top"] - word["top"]) <= 3:
            lines[-1].append(word)
        else:
            lines.append([word])
    rows = []
    for line in lines:
        cells = [[] for _ in edges[1:]]
        for word in sorted(line, key=lambda w: w["x0"]):
            middle = (word["x0"] + word["x1"]) / 2
            column = next(i for i in range(len(edges) - 1) if middle <= edges[i + 1])
            cells[column].append(word["text"])
        rows.append([" ".join(cell) for cell in cells])
    return [rows] if rows else []


def clean(cell) -> str:
    return "" if cell is None else " ".join(str(cell).split())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--pages", help="a page or a range, such as 3 or 2-4 (default: every page)")
    parser.add_argument("--csv", type=Path, help="also write each table to this folder as CSV")
    parser.add_argument("--text", action="store_true", help="print the pages' text laid out instead")
    parser.add_argument("--columns", help="the columns' edges in points, comma-separated, left to right")
    parser.add_argument("--between", help="with --columns, only the lines between these heights: TOP,BOTTOM")
    args = parser.parse_args()

    with pdfplumber.open(args.file) as pdf:
        first, last = 1, len(pdf.pages)
        if args.pages:
            start, _, end = args.pages.partition("-")
            first, last = int(start), int(end or start)
        if args.csv:
            args.csv.mkdir(parents=True, exist_ok=True)
        found = 0
        for number in range(first, min(last, len(pdf.pages)) + 1):
            page = pdf.pages[number - 1]
            if args.text:
                print(f"--- page {number}")
                print(page.extract_text(layout=True))
                continue
            tables = []
            if args.columns:
                edges = sorted(float(x) for x in args.columns.split(","))
                between = [float(y) for y in args.between.split(",")] if args.between else None
                found_tables = by_columns(page, edges, between)
            else:
                found_tables = page.extract_tables(settings_for(page))
            for table in found_tables:
                rows = [[clean(cell) for cell in row] for row in table]
                rows = [row for row in rows if any(row)]
                if len(rows) > 1 and max(len(row) for row in rows) > 1:
                    tables.append(rows)
            for index, rows in enumerate(tables, start=1):
                found += 1
                print(f"--- page {number}, table {index}: {len(rows)} rows x {max(len(r) for r in rows)} columns")
                for row in rows:
                    print(" | ".join(row))
                if args.csv:
                    target = args.csv / f"page{number}-table{index}.csv"
                    with target.open("w", newline="", encoding="utf-8") as out:
                        csv.writer(out).writerows(rows)
                    print(f"(written to {target})")
        if not args.text and found == 0:
            print("No table found. Try --text to see the pages laid out, or OCR the file first if it is a scan.")


if __name__ == "__main__":
    main()
