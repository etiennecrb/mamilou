#!/usr/bin/env python3
"""Fill in a Word document's table of contents, page counts and other fields, so the file shows them as soon as it
opens, a phone's preview included. Without this, a table of contents stays a placeholder until Word updates fields.

    update_fields.py IN.docx [OUT.docx] [--accept-changes | --reject-changes]

--accept-changes and --reject-changes first accept or reject every tracked change, as Word's "Accept All" does,
for a clean copy of a reviewed document.

Runs LibreOffice in the background, which rewrites the whole file: do it last, after your other changes, then
render the result to check it. OUT defaults to IN, replaced.
"""

import argparse
import contextlib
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path, nargs="?")
    changes = parser.add_mutually_exclusive_group()
    changes.add_argument("--accept-changes", action="store_true")
    changes.add_argument("--reject-changes", action="store_true")
    args = parser.parse_args()
    source = args.source.resolve()
    target = (args.target or args.source).resolve()
    if not source.is_file():
        sys.exit(f"no such file: {source}")
    if target.suffix.lower() != ".docx":
        sys.exit(f"cannot write {target.suffix}: give OUT a name ending in .docx")
    pipe = f"mamilou-{uuid.uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="fields-") as tmp:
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
            if args.accept_changes or args.reject_changes:
                command = ".uno:AcceptAllTrackedChanges" if args.accept_changes else ".uno:RejectAllTrackedChanges"
                dispatcher = context.ServiceManager.createInstanceWithContext(
                    "com.sun.star.frame.DispatchHelper", context
                )
                dispatcher.executeDispatch(doc.getCurrentController().getFrame(), command, "", 0, ())
            # Fields first (page numbers, dates), then the indexes, whose page numbers need the final layout.
            doc.getTextFields().refresh()
            indexes = doc.getDocumentIndexes()
            count = indexes.getCount()
            for number in range(count):
                indexes.getByIndex(number).update()
            doc.refresh()
            output = Path(tmp, "out" + target.suffix)
            doc.storeToURL(output.as_uri(), (option("FilterName", "MS Word 2007 XML"),))
            doc.close(True)
            shutil.move(output, target)
            print(f"{count} table(s) of contents or indexes updated: {target}")
        finally:
            if desktop is not None:
                with contextlib.suppress(Exception):
                    desktop.terminate()
            try:
                office.wait(timeout=20)
            except subprocess.TimeoutExpired:
                office.kill()


if __name__ == "__main__":
    main()
