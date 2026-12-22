#!/usr/bin/env python3
"""Recalculate every formula of a spreadsheet with LibreOffice, store the results in the file, and report the cells
that end in an error.

    recalc.py FILE.xlsx [OUT.xlsx] [--check]

openpyxl writes formulas without their results. Excel computes them on opening, but a phone's preview, pandas and
openpyxl's data_only=True see empty cells until something has. This fills them in. LibreOffice rewrites the whole
file in the process, in its own format (.xlsx, .xlsm, .ods or .xls). With --check, the file is left untouched: it is
only recalculated to report.

Prints JSON: how many formulas there are, and the cells in error by kind ("#DIV/0!": ["Budget!C7", ...]).
"""

import argparse
import contextlib
import json
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.connection import NoConnectException
from openpyxl import load_workbook

ERRORS = (
    "#NULL!",
    "#DIV/0!",
    "#VALUE!",
    "#REF!",
    "#NAME?",
    "#NUM!",
    "#N/A",
    "Err:502",
    "Err:504",
    "Err:508",
    "Err:522",
)
FILTERS = {
    ".xlsx": "Calc MS Excel 2007 XML",
    ".xlsm": "Calc MS Excel 2007 VBA XML",
    ".ods": "calc8",
    ".xls": "MS Excel 97",
}
SHOWN_PER_KIND = 20


def option(name: str, value) -> PropertyValue:
    prop = PropertyValue()
    prop.Name = name
    prop.Value = value
    return prop


def connect(pipe: str, office: subprocess.Popen, timeout: float = 60):
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    deadline = time.monotonic() + timeout
    while True:
        try:
            return resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
        except NoConnectException:
            if office.poll() is not None or time.monotonic() > deadline:
                sys.exit("LibreOffice did not start")
            time.sleep(0.3)


def recalculate(source: Path, target: Path | None, readable: Path) -> None:
    """Recalculate `source`, then store it as `target` in its own format (unless None) and as `readable`, an .xlsx
    copy openpyxl can read back for the report, whatever the format."""
    pipe = f"mamilou-{uuid.uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="recalc-") as tmp:
        office = subprocess.Popen(
            [
                "soffice",
                f"-env:UserInstallation={Path(tmp).as_uri()}",
                "--headless",
                "--invisible",
                "--norestore",
                f"--accept=pipe,name={pipe};urp;",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        desktop = None
        try:
            context = connect(pipe, office)
            desktop = context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
            doc = desktop.loadComponentFromURL(source.as_uri(), "_blank", 0, (option("Hidden", True),))
            if doc is None:
                sys.exit(f"LibreOffice could not open {source}")
            doc.calculateAll()
            doc.storeToURL(readable.as_uri(), (option("FilterName", FILTERS[".xlsx"]),))
            if target is not None:
                output = Path(tmp, "out" + target.suffix)
                doc.storeToURL(output.as_uri(), (option("FilterName", FILTERS[target.suffix.lower()]),))
                shutil.move(output, target)
            doc.close(True)
        finally:
            if desktop is not None:
                with contextlib.suppress(Exception):
                    desktop.terminate()
            try:
                office.wait(timeout=20)
            except subprocess.TimeoutExpired:
                office.kill()


def report(path: Path) -> dict:
    formulas = load_workbook(path, read_only=True)
    values = load_workbook(path, read_only=True, data_only=True)
    count = 0
    empty = []
    errors: dict[str, list[str]] = {}
    for sheet in formulas.worksheets:
        computed = values[sheet.title]
        for row, value_row in zip(sheet.iter_rows(), computed.iter_rows(), strict=False):
            for cell, value in zip(row, value_row, strict=False):
                if cell.data_type != "f":
                    continue
                count += 1
                where = f"{sheet.title}!{cell.coordinate}"
                result = value.value
                if isinstance(result, str) and result in ERRORS:
                    errors.setdefault(result, []).append(where)
                # openpyxl reads an empty text as None too, from a cell of text ("str").
                elif result is None and value.data_type != "str" and len(empty) < SHOWN_PER_KIND:
                    empty.append(where)
    shown = {kind: cells[:SHOWN_PER_KIND] for kind, cells in errors.items()}
    summary = {"formulas": count, "cells_in_error": sum(len(cells) for cells in errors.values()), "errors": shown}
    if empty:
        summary["formulas_without_result"] = empty
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path, nargs="?")
    parser.add_argument("--check", action="store_true", help="recalculate a copy and only report")
    args = parser.parse_args()
    source = args.source.resolve()
    if not source.is_file():
        sys.exit(f"no such file: {source}")
    if source.suffix.lower() not in FILTERS:
        sys.exit(f"not a spreadsheet LibreOffice can write back: {source.suffix} ({', '.join(FILTERS)})")
    target = None if args.check else (args.target or args.source).resolve()
    if target is not None and target.suffix.lower() not in FILTERS:
        sys.exit(f"cannot write {target.suffix}: give OUT one of {', '.join(FILTERS)}")
    with tempfile.TemporaryDirectory(prefix="recalc-report-") as scratch:
        readable = Path(scratch, "report.xlsx")
        recalculate(source, target, readable)
        summary = report(readable)
    summary["file"] = str(source if target is None else target)
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
