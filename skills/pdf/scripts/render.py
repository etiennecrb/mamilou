#!/usr/bin/env python3
"""Render a document's pages as PNG images, to look at them before handing the file over.

    render.py FILE [--out DIR] [--pages 2-4] [--dpi 80]

Word, Excel, PowerPoint and OpenDocument files go through LibreOffice to PDF first; a PDF is rendered as it is.
The images land in DIR (render-<name>/ by default, its earlier page images removed first), and their paths are printed
one per line, ready for the read tool. At 80 dpi an A4 page is about 660 x 940 pixels: enough to judge layout. Use 120
or more to read small print.
"""

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def to_pdf(source: Path, out: Path) -> Path:
    # A fresh LibreOffice profile per run: two renders at once never fight over one, and no leftover setting applies.
    with tempfile.TemporaryDirectory(prefix="render-") as tmp:
        profile = Path(tmp, "profile").as_uri()
        result = subprocess.run(
            [
                "soffice",
                f"-env:UserInstallation={profile}",
                "--headless",
                "--convert-to",
                "pdf",
                "--outdir",
                tmp,
                str(source),
            ],
            capture_output=True,
            text=True,
            timeout=300,
        )
        produced = Path(tmp, source.stem + ".pdf")
        if not produced.exists():
            sys.exit(f"LibreOffice could not convert {source}:\n{result.stdout}{result.stderr}")
        pdf = out / produced.name
        shutil.move(produced, pdf)
        return pdf


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file", type=Path)
    parser.add_argument("--out", type=Path, help="folder for the images (default: render-<name>)")
    parser.add_argument("--pages", help="a page or a range, such as 3 or 2-4 (default: every page)")
    parser.add_argument("--dpi", type=int, default=80)
    args = parser.parse_args()

    source: Path = args.file
    if not source.is_file():
        sys.exit(f"no such file: {source}")
    out: Path = args.out or Path(f"render-{source.stem}")
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("page-*.png"):
        old.unlink()

    pdf = source if source.suffix.lower() == ".pdf" else to_pdf(source, out)
    command = ["pdftoppm", "-png", "-r", str(args.dpi)]
    if args.pages:
        first, _, last = args.pages.partition("-")
        command += ["-f", first, "-l", last or first]
    subprocess.run([*command, str(pdf), str(out / "page")], check=True)
    pages = sorted(out.glob("page-*.png"))
    if not pages:
        sys.exit(f"no pages rendered from {pdf}")
    for page in pages:
        print(page)


if __name__ == "__main__":
    main()
