#!/usr/bin/env python3
"""Show what a spreadsheet holds, cell by cell, with formulas beside their results, before changing it.

    xlsx_inspect.py FILE.xlsx [--sheet NAME] [--rows 1-40] [--width 60]

For each sheet: its range, frozen panes, merged cells, tables, data validation and conditional formats, then every
non-empty cell of the rows asked for (the first 40 by default), as `B7 =SUM(B2:B6) -> 1250 [#,##0.00]`: the formula,
its last stored result, and the number format when it is not General. A result reads `?` when none is stored
(a file openpyxl wrote: run recalc.py).

It also says what in the workbook an openpyxl save would lose or change (shapes, slicers, sparklines, form controls,
threaded comments, macros without keep_vba=True, charts' styling), so you know before editing it.
"""

import argparse
import re
import zipfile

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

# Parts of the package openpyxl does not read back, by file name, or by what a sheet or drawing's XML holds.
DROPPED_PARTS = {
    r"xl/slicers/[^/]+": "slicer(s)",
    r"xl/ctrlProps/[^/]+": "form control(s)",
    r"xl/threadedComments/[^/]+": "threaded comment(s) (old-style notes are kept)",
}
DROPPED_XML = {
    (r"xl/drawings/drawing\d+\.xml", b"<xdr:sp>"): "shape(s): text boxes, arrows, buttons",
    (r"xl/drawings/drawing\d+\.xml", b"<xdr:sp "): "shape(s): text boxes, arrows, buttons",
    (r"xl/worksheets/sheet\d+\.xml", b"sparklineGroup "): "sparkline group(s)",
}


def shorten(value, width: int, quote: bool = True) -> str:
    text = repr(value) if quote and isinstance(value, str) else str(value)
    return text if len(text) <= width else text[: width - 1] + "…"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--sheet", help="only this sheet")
    parser.add_argument("--rows", default="1-40", help="rows to show, such as 1-40 or 100-150")
    parser.add_argument("--width", type=int, default=60, help="longest value shown")
    args = parser.parse_args()
    first, _, last = args.rows.partition("-")
    first_row, last_row = int(first), int(last or first)

    lost: dict[str, int] = {}
    with zipfile.ZipFile(args.file) as package:
        names = package.namelist()
        for pattern, label in DROPPED_PARTS.items():
            if count := sum(1 for name in names if re.fullmatch(pattern, name)):
                lost[label] = lost.get(label, 0) + count
        for (pattern, marker), label in DROPPED_XML.items():
            for name in names:
                if re.fullmatch(pattern, name) and (count := package.read(name).count(marker)):
                    lost[label] = lost.get(label, 0) + count
        charts = sum(1 for name in names if re.fullmatch(r"xl/charts/chart\d+\.xml", name))
        macros = "xl/vbaProject.bin" in names
    warnings = [f"drops {count} {label}" for label, count in lost.items()]
    if charts:
        warnings.append(f"keeps the {charts} chart(s) but may lose their colours and styling")
    if macros:
        warnings.append("keeps the macros only with load_workbook(..., keep_vba=True) and a .xlsm name")
    if warnings:
        print("Saving this file with openpyxl " + "; ".join(warnings) + ".")
        print()

    # Formulas, layout and tables need a full load; the stored results only for the rows shown, read as they stream.
    formulas = load_workbook(args.file, keep_vba=args.file.lower().endswith(".xlsm"))
    values = load_workbook(args.file, data_only=True, read_only=True)
    sheets = [formulas[args.sheet]] if args.sheet else formulas.worksheets
    for sheet in sheets:
        details = [sheet.dimensions]
        if sheet.sheet_state != "visible":
            details.append(sheet.sheet_state)
        if sheet.freeze_panes:
            details.append(f"frozen at {sheet.freeze_panes}")
        if sheet.merged_cells.ranges:
            merged = [str(r) for r in sheet.merged_cells.ranges]
            details.append(f"merged {', '.join(merged[:8])}" + (" …" if len(merged) > 8 else ""))
        for name, ref in sheet.tables.items():
            details.append(f"table {name} {ref}")
        if sheet.auto_filter.ref:
            details.append(f"filter {sheet.auto_filter.ref}")
        if sheet.data_validations.dataValidation:
            details.append(f"{len(sheet.data_validations.dataValidation)} data validation(s)")
        if len(sheet.conditional_formatting):
            details.append(f"{len(sheet.conditional_formatting)} conditional format(s)")
        print(f'sheet "{sheet.title}": ' + ", ".join(details))

        computed = {}
        last_shown = min(last_row, sheet.max_row)
        for number, row in enumerate(
            values[sheet.title].iter_rows(min_row=first_row, max_row=last_shown), start=first_row
        ):
            for column, cell in enumerate(row, start=1):
                # openpyxl reads an empty text as None too, from a cell of text ("str").
                empty = cell.value is None and cell.data_type == "str"
                computed[f"{get_column_letter(column)}{number}"] = "" if empty else cell.value
        for row in sheet.iter_rows(min_row=first_row, max_row=last_shown):
            for cell in row:
                if cell.value is None:
                    continue
                shown = f"  {cell.coordinate} "
                if cell.data_type == "f":
                    result = computed.get(cell.coordinate)
                    formula = (
                        cell.value if isinstance(cell.value, str) else getattr(cell.value, "text", str(cell.value))
                    )
                    shown += f"{shorten(formula, args.width, quote=False)} -> " + (
                        "?" if result is None else shorten(result, args.width)
                    )
                else:
                    shown += shorten(cell.value, args.width)
                if cell.number_format != "General":
                    shown += f" [{cell.number_format}]"
                print(shown)
        if sheet.max_row > last_row:
            print(f"  … rows {last_row + 1}-{sheet.max_row} not shown (--rows)")
        print()
    values.close()


if __name__ == "__main__":
    main()
