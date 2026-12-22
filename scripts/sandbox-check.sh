#!/usr/bin/env bash
# Checks the local sandbox's image (docker/sandbox.Dockerfile) in a container shut in as the app makes one: a numeric
# user with no passwd entry, no network, a read-only root, no capability, /tmp a small tmpfs and HOME the only folder it
# writes in, with the skills mounted read-only. The programs the skills call each do real work there, and the skills'
# scripts pass scripts/skills-check.py. CI runs it.
#
#   scripts/sandbox-check.sh [image]          # mamilou-sandbox by default
set -Eeuo pipefail

image=${1:-mamilou-sandbox}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
home=$(mktemp -d)
log=$(mktemp)
# The conversation's folder belongs to its user, as the app makes it: root in a container of the image chowns it, so
# the check needs no sudo, and removes what that user wrote on the way out.
trap 'docker run --rm -v "${home}:/w" "${image}" rm -rf /w/1; rmdir "${home}"; rm -f "${log}"' EXIT
docker run --rm -v "${home}:/w" "${image}" install -d -o 100001 -g 100001 -m 0700 /w/1

shut_in=(
	--network none --read-only --tmpfs "/tmp:rw,noexec,nosuid,nodev,size=256m" --cap-drop ALL
	--security-opt no-new-privileges
	--memory 1g --memory-swap 1g --cpus 2 --pids-limit 1024 --user 100001:100001 -e HOME=/work/1 -w /work/1
	-v "${home}/1:/work/1" -v "${root}/skills:/opt/mamilou/skills:ro" -v "${root}/scripts:/opt/mamilou/scripts:ro"
)
status=0
docker run --rm -i "${shut_in[@]}" "${image}" bash -s >"${log}" 2>&1 <<'EOF' || status=$?
set -Eeuo pipefail
skills=/opt/mamilou/skills
echo "as $(id -u):$(id -g), python3 is $(command -v python3)"
python3 - <<'PY'
import importlib

import PIL

for name in ["pptx", "pdfplumber", "PIL", "pypdfium2", "xlsxwriter", "docx", "openpyxl", "pandas", "pypdf",
             "reportlab", "matplotlib", "uno"]:
    module = importlib.import_module(name)
    print(f"  {name} {getattr(module, '__version__', '')}".rstrip())
assert PIL.__version__ == "13.0.0", f"the venv's Pillow is not first: {PIL.__version__}"
PY

python3 - <<'PY'
import matplotlib.pyplot as plt
from docx import Document
from openpyxl import Workbook
from pptx import Presentation

doc = Document()
doc.add_heading("Hello Mamilou", 1)
doc.add_paragraph("A small document to check the sandbox.")
doc.save("hello.docx")
book = Workbook()
book.active["A1"], book.active["A2"], book.active["A3"] = 2, 3, "=A1*A2"
book.save("sum.xlsx")
plt.plot([1, 2, 3], [2, 1, 3])
plt.savefig("chart.png")
deck = Presentation()
deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = "Hello deck"
deck.save("deck.pptx")
PY
soffice --headless --convert-to pdf hello.docx >/dev/null
pdftotext hello.pdf - | grep -q "Hello Mamilou"
echo "soffice: hello.docx to hello.pdf, whose text pdftotext reads"
qpdf --check hello.pdf >/dev/null
echo "qpdf: hello.pdf has no error"
python3 "${skills}/docx/scripts/update_fields.py" hello.docx
python3 "${skills}/docx/scripts/render.py" hello.docx --out pages
python3 "${skills}/pptx/scripts/render.py" deck.pptx --out slides
python3 "${skills}/xlsx/scripts/recalc.py" sum.xlsx
# Each step on a line of its own: set -e stops at the one that fails, which it ignores before an &&.
tesseract pages/page-1.png - -l fra+eng 2>/dev/null | grep -q "Hello"
echo "tesseract reads the rendered page"
img2pdf --pagesize A4 chart.png -o chart.pdf
ocrmypdf -q -l eng --force-ocr chart.pdf chart-ocr.pdf
echo "img2pdf and ocrmypdf: chart.png to a searchable chart-ocr.pdf"
gs -q -sDEVICE=pdfwrite -dPDFSETTINGS=/ebook -dNOPAUSE -dBATCH -sOutputFile=small.pdf hello.pdf
echo "gs: hello.pdf re-encoded"
printf '# Notes\n\nSome *text*.\n' >notes.md
pandoc notes.md -o notes.docx
pandoc notes.md -s -o notes.pdf --pdf-engine=weasyprint --metadata title=Notes 2>/dev/null
echo "pandoc and weasyprint: notes.md to notes.docx and notes.pdf"
# An iPhone photo: a 64x48 HEVC-coded HEIC, made with heif-enc.
base64 -d >photo.heic <<'HEIC'
AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAX1tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAAB
AAAAImlsb2MAAAAAREAAAQABAAAAAAGhAAEAAAAAAAAAHwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAA/WlwcnAAAADdaXBjbwAA
AHZodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQAqQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbq
5Ka5uAhoMCAAAAMDIAAAAwAhYgABAAZEAcFzwIkAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xhcAAAAEAAAAABAAAA
MAAAAAEAAAAAAAAAAv////AAAAACAAAAEHBpeGkAAAAAAwgICAAAABhpcG1hAAAAAAAAAAEAAQWBAgMFhAAAACdtZGF0AAAAGygBrwT4cWTTt/9/f///
0mY7L+ypcO0nwD9vwA==
HEIC
heif-convert photo.heic photo.jpg >/dev/null
python3 -c 'from PIL import Image; assert Image.open("photo.jpg").size == (64, 48)'
echo "heif-convert: photo.heic to photo.jpg"
echo '{"total": 6}' | jq -e '.total == 6' >/dev/null
echo "jq reads JSON"
# The everyday tools that stand in for a Sprite's base image.
file -b hello.pdf >/dev/null && zip -q notes.zip notes.md && unzip -tq notes.zip >/dev/null && xz -k notes.md &&
	sqlite3 :memory: 'select 1' >/dev/null && less -V >/dev/null && echo 1+1 | bc >/dev/null &&
	git --version >/dev/null && ps -o pid= -p $$ >/dev/null && killall --version 2>/dev/null ||
	{ echo "an everyday tool is missing or fails"; exit 1; }
echo "file, zip, unzip, xz, sqlite3, less, bc, git, ps and killall run"
python3 /opt/mamilou/scripts/skills-check.py
# The fonts Office documents expect, each found under its own name rather than a fallback.
for font in "Liberation Sans" "Carlito" "Caladea"; do
	fc-match "${font}" | grep -q "\"${font}\""
done
echo "fonts: Liberation, Carlito and Caladea"
for program in "tesseract --version" "pandoc --version" "jq --version" "weasyprint --version" "ocrmypdf --version" \
	"gs --version" "qpdf --version" "pdftotext -v" "soffice --version" "heif-convert --version"; do
	# Assigned first: set -e ignores a failure inside an echo's argument.
	version=$(${program} 2>&1)
	echo "${program}: ${version%%$'\n'*}"
done
echo "HOME after the checks:"
find "${HOME}" -maxdepth 2 -name '.*' | sort | sed 's/^/  /'
# The image's font cache covers every font, LibreOffice's included: none is scanned again per conversation.
if [ -e "${HOME}/.cache/fontconfig" ]; then
	echo "fontconfig scanned fonts again into HOME: the image's font cache misses a folder"
	exit 1
fi
EOF
cat "${log}"
if ((status != 0)); then
	echo "FAIL  a check failed in the container" >&2
	exit 1
fi
# A program that finds no writable folder for its cache or settings warns and goes on, slower or without them.
if grep -iE "not writable|cannot write|no writable|read-only file system" "${log}" >/dev/null; then
	echo "FAIL  a program wanted to write outside HOME and /tmp" >&2
	exit 1
fi
echo "ok    the sandbox image's programs work, shut in as the app runs them"
