#!/usr/bin/env python3
"""
DeltaTrack diff service — stdin/stdout bridge for BillTrax Node.js pipeline.

Two modes, chosen by the input JSON on stdin:

  {"from_xml": "...", "to_xml": "..."}
      -> JSON array of diff items compatible with BillTrax section_diff_items schema
  {"mode": "sections", "xml": "..."}
      -> JSON array of the version's sections (BillSection shape), the rows BillTrax
         stores in bill_sections. Diff items are joined to those rows by exact body
         text, so both must come from this same engine.

Nodes with no body text (a section whose text all sits in its subsections) are left
out of both outputs: they carry nothing to show.

Called by src/lib/python-diff.ts as a child process. Never runs in the browser.
Needs the deltatrack package installed: pip install -r requirements.txt
"""

import difflib
import json
import sys
import tempfile
from pathlib import Path

try:
    from deltatrack.bill_tree import normalize_bill
    from deltatrack.diff_bill import (
        BillDiff,
        NodeDiff,
        compute_financial_change,
        diff_bills,
        financial_change_to_dict,
    )
except ModuleNotFoundError as e:
    sys.stderr.write(
        f"diff_service error: {e}. Install the DeltaTrack engine with "
        f"`pip install -r requirements.txt` into the Python that runs this script "
        f"({sys.executable}), or point DELTATRACK_PYTHON at one that has it.\n"
    )
    sys.exit(1)

# Skip word-seg precompute for bodies larger than this — falls back to client-side
BODY_CAP = 30_000


def word_diff_spans(old_text: str, new_text: str) -> list[dict] | None:
    """
    Produce [{type: same|add|remove, text: str}] spans from two texts.
    Returns None when texts are too dissimilar (< 40%) — caller shows stacked display.
    Uses SequenceMatcher.get_opcodes() for opcode-aligned word diff (superior to LCS backtrack).
    """
    ow = old_text.split()
    nw = new_text.split()
    if not ow and not nw:
        return []

    sm = difflib.SequenceMatcher(None, ow, nw, autojunk=False)
    # Fast bail: upper bound checks before full ratio()
    if sm.real_quick_ratio() < 0.4:
        return None
    if sm.quick_ratio() < 0.4:
        return None
    if sm.ratio() < 0.4:
        return None

    spans: list[dict] = []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            spans.append({"type": "same", "text": " ".join(ow[i1:i2])})
        elif op == "replace":
            spans.append({"type": "remove", "text": " ".join(ow[i1:i2])})
            spans.append({"type": "add", "text": " ".join(nw[j1:j2])})
        elif op == "delete":
            spans.append({"type": "remove", "text": " ".join(ow[i1:i2])})
        elif op == "insert":
            spans.append({"type": "add", "text": " ".join(nw[j1:j2])})

    return spans


def build_item(change: "NodeDiff") -> dict:
    """Convert a NodeDiff to a BillTrax-compatible diff item dict."""
    old_text = change.old_text or ""
    new_text = change.new_text or ""

    heading = ""
    if change.match_path:
        heading = change.match_path[-1]

    item: dict = {
        "op": change.change_type,
        "similarity": None,
        "matchPath": list(change.match_path),
        "displayPathOld": list(change.display_path_old or []),
        "displayPathNew": list(change.display_path_new or []),
        "heading": heading,
        "sectionNumber": change.section_number or "",
        "oldText": old_text or None,
        "newText": new_text or None,
        "wordSegments": None,
        "financial": None,
    }

    if change.change_type in ("modified", "moved") and old_text and new_text:
        # Compute similarity (mirrors TypeScript textSimilarity)
        sm = difflib.SequenceMatcher(None, old_text.split(), new_text.split(), autojunk=False)
        item["similarity"] = round(sm.ratio(), 4)

        # Word segments (skipped for outlier sections > BODY_CAP)
        if len(old_text) <= BODY_CAP and len(new_text) <= BODY_CAP:
            item["wordSegments"] = word_diff_spans(old_text, new_text)

        # Financial
        fc = compute_financial_change(old_text, new_text)
        if fc and fc.amounts_changed:
            item["financial"] = financial_change_to_dict(fc)

    elif change.change_type in ("added", "removed"):
        # Financial extraction for single-side changes
        text = new_text or old_text
        fc = compute_financial_change(
            old_text if change.change_type == "removed" else None,
            new_text if change.change_type == "added" else None,
        )
        if fc and (fc.old_amounts or fc.new_amounts):
            item["financial"] = financial_change_to_dict(fc)

    return item


def parse_xml_string(xml_str: str) -> "BillTree":  # type: ignore[name-defined]
    """Write xml_str to a temp file, parse with normalize_bill, clean up."""
    with tempfile.NamedTemporaryFile(suffix=".xml", mode="wb", delete=False) as f:
        f.write(xml_str.encode("utf-8"))
        tmp = Path(f.name)
    try:
        return normalize_bill(tmp)
    finally:
        tmp.unlink(missing_ok=True)


def run(from_xml: str, to_xml: str) -> list[dict]:
    old_tree = parse_xml_string(from_xml)
    new_tree = parse_xml_string(to_xml)
    diff: BillDiff = diff_bills(old_tree, new_tree)
    return [build_item(c) for c in diff.changes if c.old_text or c.new_text]


def sections(xml: str) -> list[dict]:
    """The version's nodes that carry body text, in document order."""
    tree = parse_xml_string(xml)
    return [
        {
            "matchPath": list(node.match_path),
            "displayPath": list(node.display_path),
            "tag": node.tag,
            "elementId": node.element_id,
            "heading": node.header_text,
            "body": node.body_text,
            "sectionNumber": node.section_number,
            "divisionLabel": node.division_label,
        }
        for node in tree.nodes
        if node.body_text
    ]


def main() -> None:
    try:
        data = json.loads(sys.stdin.buffer.read())
        if data.get("mode") == "sections":
            result = sections(data["xml"])
        else:
            result = run(data["from_xml"], data["to_xml"])
        sys.stdout.write(json.dumps(result, ensure_ascii=False))
    except Exception as e:
        sys.stderr.write(f"diff_service error: {e}\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
