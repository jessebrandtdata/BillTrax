"""Tests for scripts/diff_service.py against the installed deltatrack package.

Run: python scripts/test_diff_service.py   (with requirements.txt installed)

The fixtures are H.R. 4366 (119th Congress) as introduced and as reported in the House.
"""

import json
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).parent
SERVICE = HERE / "diff_service.py"
IH = (HERE / "fixtures" / "119-hr-4366-ih.xml").read_text()
RH = (HERE / "fixtures" / "119-hr-4366-rh.xml").read_text()
SECTION_KEYS = {
    "matchPath",
    "displayPath",
    "tag",
    "elementId",
    "heading",
    "body",
    "sectionNumber",
    "divisionLabel",
}


def call(payload: dict) -> list[dict]:
    r = subprocess.run(
        [sys.executable, str(SERVICE)], input=json.dumps(payload).encode(), capture_output=True
    )
    if r.returncode:
        raise AssertionError(r.stderr.decode())
    return json.loads(r.stdout)


class DiffServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.items = call({"from_xml": IH, "to_xml": RH})
        cls.from_sections = call({"mode": "sections", "xml": IH})
        cls.to_sections = call({"mode": "sections", "xml": RH})

    def test_sections_have_the_stored_shape_and_body_text(self) -> None:
        self.assertTrue(self.from_sections)
        for s in self.from_sections + self.to_sections:
            self.assertEqual(set(s), SECTION_KEYS)
            self.assertTrue(s["body"])

    def test_every_diff_item_side_is_a_section_body(self) -> None:
        # section-diff.ts joins diff items to stored sections by exact body text.
        from_bodies = {s["body"] for s in self.from_sections}
        to_bodies = {s["body"] for s in self.to_sections}
        for item in self.items:
            if item["oldText"]:
                self.assertIn(item["oldText"], from_bodies)
            if item["newText"]:
                self.assertIn(item["newText"], to_bodies)

    def test_no_item_without_text(self) -> None:
        for item in self.items:
            self.assertTrue(item["oldText"] or item["newText"])

    def test_the_reported_version_changes_the_bill(self) -> None:
        self.assertTrue(any(item["op"] != "unchanged" for item in self.items))


if __name__ == "__main__":
    unittest.main()
