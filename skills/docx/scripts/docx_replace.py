#!/usr/bin/env python3
"""Replace text in a Word document and keep its formatting, optionally as tracked changes.

    docx_replace.py IN.docx OUT.docx --replace OLD NEW [--replace OLD NEW ...] [--track --author NAME]

Word splits a sentence into runs wherever its formatting, spelling marks or editing history change, so a phrase you
can read in the document is often not one piece of XML, and python-docx's run.text cannot find it. This script
searches each paragraph's visible text as a whole (body, tables, text boxes, headers and footers), and gives the new
text the formatting of the run where the old text started. Matching is exact and case-sensitive; a match never
spans two paragraphs.

With --track, each replacement is a tracked change by NAME: the old text deleted, the new
inserted, for the person to accept or reject in Word. An empty NEW deletes.

Prints how many times each OLD was replaced; exits 1 if one was never found.
"""

import argparse
import copy
import sys
from datetime import UTC, datetime

from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

W_P = qn("w:p")
W_R = qn("w:r")
W_T = qn("w:t")
W_RPR = qn("w:rPr")
W_RPR_CHANGE = qn("w:rPrChange")
REMOVED = {qn("w:del"), qn("w:moveFrom")}
# A text box is written twice, for new and old Word (mc:Choice and mc:Fallback): both copies change, one is counted.
FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"
TEXT_ATOMS = {qn("w:t"): None, qn("w:tab"): "\t", qn("w:br"): "\n", qn("w:cr"): "\n"}
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def own_runs(p):
    """The paragraph's visible runs in order: not deleted, and not those of a text box nested in it."""
    runs = []
    for run in p.iter(W_R):
        if next(run.iterancestors(W_P), None) is not p:
            continue
        if any(a.tag in REMOVED for a in run.iterancestors()):
            continue
        runs.append(run)
    return runs


def atom_text(child):
    """A run child's visible text: a w:t's, a tab's or a break's; None for anything else (pictures, fields...)."""
    if child.tag == W_T:
        return child.text or ""
    return TEXT_ATOMS.get(child.tag)


def run_text(run) -> str:
    return "".join(text for child in run if (text := atom_text(child)) is not None)


def set_text(t, text: str) -> None:
    t.text = text
    if text != text.strip():
        t.set(XML_SPACE, "preserve")


def split_run(run, at: int, ids):
    """Split a run at text offset `at`; the run keeps what is before it, and the returned copy, placed after it, the
    rest. A child with no text (a picture, a field mark) goes to the copy when it sits right at `at`, and a tracked
    formatting change in the copy gets an id of its own. Returns None when `at` is at either end."""
    if at <= 0 or at >= len(run_text(run)):
        return None
    tail = copy.deepcopy(run)
    for change in tail.iter(W_RPR_CHANGE):
        change.set(qn("w:id"), str(ids.take()))
    run.addnext(tail)
    for side, before in ((run, True), (tail, False)):
        offset = 0
        for child in list(side):
            if child.tag == W_RPR:
                continue
            text = atom_text(child)
            start = offset
            end = offset + (len(text) if text is not None else 0)
            offset = end
            if text is None:
                keep = start < at if before else start >= at
            elif start < at < end:
                set_text(child, text[: at - start] if before else text[at - start :])
                continue
            else:
                keep = end <= at if before else start >= at
            if not keep:
                side.remove(child)
    return tail


def keep_extras(run) -> None:
    """Move what a run holds besides text (a picture, a field mark) into a run of its own just before it, so that
    replacing the run's text never removes them."""
    extras = [child for child in run if child.tag != W_RPR and atom_text(child) is None]
    if not extras:
        return
    holder = OxmlElement("w:r")
    properties = run.find(W_RPR)
    if properties is not None:
        holder.append(copy.deepcopy(properties))
    for child in extras:
        holder.append(child)
    run.addprevious(holder)


def isolate(p, start: int, end: int, ids):
    """Split the paragraph's runs so that [start, end) of its visible text is exactly a sequence of whole runs."""
    for cut in (end, start):
        offset = 0
        for run in own_runs(p):
            length = len(run_text(run))
            if offset < cut < offset + length:
                split_run(run, cut - offset, ids)
                break
            offset += length
    chosen, offset = [], 0
    for run in own_runs(p):
        length = len(run_text(run))
        if start <= offset and offset + length <= end and length > 0:
            chosen.append(run)
        offset += length
    return chosen


class Ids:
    """Fresh w:id values for revisions, after the highest one in the document."""

    def __init__(self, roots):
        taken = [int(v) for root in roots for e in root.iter() if (v := e.get(qn("w:id"))) and v.lstrip("-").isdigit()]
        self.next_id = max(taken, default=0) + 1

    def take(self) -> int:
        self.next_id += 1
        return self.next_id - 1


class Revisions:
    """Author and time for tracked changes, with fresh ids."""

    def __init__(self, ids: Ids, author: str):
        self.ids = ids
        self.author = author
        self.date = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

    def element(self, tag):
        node = OxmlElement(tag)
        node.set(qn("w:id"), str(self.ids.take()))
        node.set(qn("w:author"), self.author)
        node.set(qn("w:date"), self.date)
        return node


def new_run_like(run, text: str):
    """A run with `run`'s formatting and `text`, whose newlines break the line and whose tabs are Word's: new text, so
    without the record of a past formatting change."""
    fresh = OxmlElement("w:r")
    properties = run.find(W_RPR)
    if properties is not None:
        properties = copy.deepcopy(properties)
        for change in properties.findall(W_RPR_CHANGE):
            properties.remove(change)
        fresh.append(properties)
    fresh.text = text
    return fresh


def replace_in(p, old: str, new: str, ids, revisions) -> int:
    count = 0
    position = 0
    while True:
        visible = "".join(run_text(run) for run in own_runs(p))
        start = visible.find(old, position)
        if start < 0:
            return count
        runs = isolate(p, start, start + len(old), ids)
        if not runs:
            return count
        first, last = runs[0], runs[-1]
        for run in runs:
            keep_extras(run)
        if revisions is None:
            if new:
                last.addnext(new_run_like(first, new))
            for run in runs:
                run.getparent().remove(run)
        else:
            for run in runs:
                wrapper = revisions.element("w:del")
                run.addprevious(wrapper)
                wrapper.append(run)
                for t in run.findall(W_T):
                    t.tag = qn("w:delText")
            if new:
                inserted = revisions.element("w:ins")
                inserted.append(new_run_like(first, new))
                last.getparent().addnext(inserted)
        count += 1
        position = start + len(new)


def story_roots(doc):
    """The body and every header and footer, as XML roots."""
    roots = [doc.element.body]
    for rel in doc.part.rels.values():
        if rel.reltype in (RT.HEADER, RT.FOOTER) and not rel.is_external:
            roots.append(rel.target_part.element)
    return roots


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source")
    parser.add_argument("target")
    parser.add_argument("--replace", nargs=2, action="append", metavar=("OLD", "NEW"), required=True)
    parser.add_argument("--track", action="store_true", help="record each replacement as a tracked change")
    parser.add_argument("--author", help="the tracked changes' author, required with --track")
    args = parser.parse_args()
    if args.track and not args.author:
        parser.error("--track needs --author NAME")

    doc = Document(args.source)
    roots = story_roots(doc)
    ids = Ids(roots)
    revisions = Revisions(ids, args.author) if args.track else None
    missing = False
    for old, new in args.replace:
        if old == "":
            sys.exit("OLD must not be empty")
        count = 0
        for root in roots:
            for p in list(root.iter(W_P)):
                found = replace_in(p, old, new, ids, revisions)
                if not any(ancestor.tag == FALLBACK for ancestor in p.iterancestors()):
                    count += found
        print(f"{count} x {old!r} -> {new!r}")
        missing = missing or count == 0
    doc.save(args.target)
    sys.exit(1 if missing else 0)


if __name__ == "__main__":
    main()
