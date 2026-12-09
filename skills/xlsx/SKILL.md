---
name: xlsx
description: Create, read, edit and fix spreadsheets (.xlsx, .xlsm, .xls, .ods) and CSV or TSV files. Use whenever a spreadsheet is attached or wanted, such as a budget, expense tracker, schedule, invoice, inventory, price comparison, loan or savings table, or sign-up list; for formulas, totals, charts or conditional formats; for cleaning up or converting exported data such as a bank statement; or to turn a table from a message, a PDF or a web page into a spreadsheet.
compatibility: Needs the assistant's computer, with openpyxl, pandas and LibreOffice, as the Sprite's bootstrap installs them.
metadata:
  mamilou-needs: computer
---

# Spreadsheets

Its scripts are in `/opt/mamilou/skills/xlsx/scripts/`: run them by their full path, `python3 /opt/mamilou/skills/xlsx/scripts/<script>.py`. Below they are written from the skill's folder, as `scripts/<script>.py`. Work on copies in your directory; leave the attachment itself as it came.

## Read one

- **Look before you touch:** `python3 scripts/xlsx_inspect.py FILE.xlsx [--sheet NAME] [--rows 1-40]` lists each sheet's range, frozen panes, merged cells, tables and validations. It then prints every non-empty cell, formulas beside their stored results (`B7 =SUM(B2:B6) -> 1250 [#,##0.00 €]`), and says what an openpyxl save would lose (shapes, slicers, sparklines, chart styling, macros).
- **Data to analyse:** `pandas.read_excel(path, sheet_name=None)` gives every sheet as a DataFrame. Find the header row first, since many sheets start with a title or blank rows (`header=2`, `skiprows`), and check the dtypes: a column of numbers stored as text sums to nothing.
- **openpyxl reads either formulas or results, never both at once:** `load_workbook(path)` gives formula strings, and `load_workbook(path, data_only=True)` the results last stored. Never save a workbook loaded with `data_only=True`: every formula becomes a fixed number.
- **.xls or .ods:** convert it first with `soffice --headless --convert-to xlsx FILE.xls`, then read the `.xlsx`: pandas has no reader for either here.
- **CSV exported from a French bank or Excel:** it is usually `;`-separated, in Windows-1252 or UTF-8 with a BOM, with decimal commas. Use `pd.read_csv(path, sep=None, engine="python", encoding="utf-8-sig", decimal=",", thousands=" ")`, try `encoding="cp1252"` when accents come out wrong, and parse dates with `dayfirst=True`.

## Make or change one

Use openpyxl. pandas `to_excel` is fine for a raw dump of data, but the result has no formulas, widths or formats; finish it with openpyxl.

**The sheet must keep working after you leave.** Put inputs in cells and compute everything else with formulas that refer to them. Write `ws["B10"] = "=SUM(B2:B9)"` and `"=B4*$B$1"`, never a total you computed in Python. Then the person can change a number and see the rest follow. Put assumptions (a rate, a price, a date) in labelled cells of their own, near the top or on a sheet named for them, and refer to them with absolute references (`$B$1`).

**Formulas LibreOffice and every Excel agree on:**

- `SUM`, `SUMIFS`, `COUNTIFS`, `AVERAGEIFS`, `IF`, `IFERROR`, `INDEX`/`MATCH`, `VLOOKUP`, `ROUND`, `DATE`, `EDATE`, `EOMONTH`, `NETWORKDAYS`, `PMT` and `TEXT` work everywhere. Separate arguments with commas, whatever the person's language: the file stores formulas in English.
- Functions newer than Excel 2010 need the `_xlfn.` prefix when openpyxl writes them, or they turn into `#NAME?`: `=_xlfn.XLOOKUP(...)`, `_xlfn.XMATCH`, `_xlfn.TEXTJOIN`, `_xlfn.CONCAT`, `_xlfn.IFS`, `_xlfn.SWITCH`, `_xlfn.MAXIFS`, `_xlfn.MINIFS`, `_xlfn.LET`.
- Do not use functions that spill over several cells (`FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`): openpyxl cannot mark the range they fill, and only the first cell gets a value. Sort, filter and de-duplicate in Python, then write the cells.
- Quote sheet names with spaces: `='Budget 2026'!B4`. Guard every division by a cell that can be empty or zero: `=IF(B5=0,"",C5/B5)`.

**Presentation:**

- Make the header row bold with a light fill (`PatternFill("solid", fgColor="DDEBF7")`), freeze it (`ws.freeze_panes = "A2"`), and turn the data into a table (`openpyxl.worksheet.table.Table`) or at least an auto-filter.
- Set column widths (`ws.column_dimensions["A"].width = 28`) to fit the content; openpyxl never sizes them.
- Number formats go on every number cell: `'#,##0.00 "€"'` for euros, `'0.0%'` for rates stored as fractions (0.15, not 15), `'DD/MM/YYYY'` for dates written as `datetime.date` (never as text), and `'#,##0'` for counts. Separators in a format code are always `,` and `.`; Excel shows them in the reader's own locale.
- Use colour for meaning, not decoration. One quiet accent is enough, and conditional formatting (`openpyxl.formatting.rule.CellIsRule`) is for flagging values, such as a budget line over plan in red.
- Drop-down lists use `DataValidation(type="list", formula1='"Oui,Non"')`.
- Charts use `openpyxl.chart` (`BarChart`, `LineChart`, `PieChart`) fed by `Reference`s to the cells, so the chart follows the data. Give each a title and axis titles.
- A sheet someone will fill in needs its input cells marked (a fill colour, explained in one line at the top), and protection only if asked.

**Changing someone's file:** run `xlsx_inspect.py` first, then keep their conventions: their fonts, colours, number formats and layout win over everything above. Write only where you were asked to, and leave their formulas alone unless fixing them was the task. If the inspector says an openpyxl save would drop something, tell the person, or write your result to a new file. A `.xlsm` loses its macros unless you load it with `keep_vba=True` and save it under a `.xlsm` name.

## Recalculate and check (every time the file has formulas)

openpyxl stores formulas without their results: Excel computes them on opening, but a phone's preview, pandas and `data_only=True` see blanks. Before handing the file over:

```bash
python3 scripts/recalc.py budget.xlsx            # rewrites it with every result filled in
python3 scripts/recalc.py theirs.xlsx --check    # only reports, leaves the file as it is
```

It prints JSON: the number of formulas, and the cells in error by kind (`"#DIV/0!": ["Budget!C7"]`, `#REF!`, `#NAME?`, `#VALUE!`, `#N/A`). Fix each one and run it again until `cells_in_error` is 0. A formula written in lower case after recalculation (`=xlookup(...)`) is one LibreOffice did not know: it needs the `_xlfn.` prefix, or another function.

No error does not mean right. Read back a few results with `xlsx_inspect.py` and check them against numbers you can work out by hand: a total, one row, the last line of a schedule. Ranges that stop one row short are the most common silent mistake.

To see the sheet as the person will, run `python3 scripts/render.py FILE.xlsx` and look at the pages it prints (printed sheets, so very wide ones split across pages). Then hand it over with `create_artifact`, and say in a sentence which cells are inputs.
