import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from bump import bump_package_json, bump_patch


class BumpPatchTests(unittest.TestCase):
    def test_increments_patch(self):
        self.assertEqual(bump_patch("0.8.11"), "0.8.12")
        self.assertEqual(bump_patch("1.2.999"), "1.2.1000")
        self.assertEqual(bump_patch("0.0.0"), "0.0.1")

    def test_rejects_non_strict_versions(self):
        for bad in ("v0.8.11", "0.8", "0.8.11-beta", "0.8.11+build", "01.2.3", " 0.8.11", "", "a.b.c"):
            with self.subTest(version=bad):
                with self.assertRaises(ValueError):
                    bump_patch(bad)


class PackageJsonTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        self.path = self.dir / "package.json"

    def tearDown(self):
        self._tmp.cleanup()

    def test_updates_version_and_preserves_other_fields(self):
        original = {"name": "kova-agent", "version": "0.8.11", "private": True, "nested": {"b": 2, "a": 1}}
        self.path.write_text(json.dumps(original) + "\n", encoding="utf-8")
        result = bump_package_json(self.path)
        self.assertEqual(result["version"], "0.8.12")
        text = self.path.read_text(encoding="utf-8")
        self.assertTrue(text.endswith("\n"))
        written = json.loads(text)
        self.assertEqual(written["version"], "0.8.12")
        self.assertEqual(written["nested"], {"b": 2, "a": 1})
        self.assertEqual(written["private"], True)

    def test_invalid_input_leaves_file_unchanged(self):
        cases = [
            "{not json",
            "[]",
            json.dumps({"name": "no-version"}),
            json.dumps({"version": 12}),
            json.dumps({"version": "v1.2.3"}),
        ]
        for content in cases:
            with self.subTest(content=content):
                self.path.write_text(content, encoding="utf-8")
                with self.assertRaises(ValueError):
                    bump_package_json(self.path)
                self.assertEqual(self.path.read_text(encoding="utf-8"), content)

    def test_cli_success_and_failure(self):
        script = Path(__file__).resolve().parents[1] / "bump.py"
        self.path.write_text(json.dumps({"name": "kova-agent", "version": "0.8.11"}) + "\n", encoding="utf-8")
        ok = subprocess.run(
            [sys.executable, str(script), str(self.path)],
            capture_output=True, text=True,
        )
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(ok.stdout.strip(), "0.8.12")
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8"))["version"], "0.8.12")

        self.path.write_text(json.dumps({"version": "bad"}) + "\n", encoding="utf-8")
        bad = subprocess.run(
            [sys.executable, str(script), str(self.path)],
            capture_output=True, text=True,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("error", bad.stderr.lower())
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8"))["version"], "bad")


if __name__ == "__main__":
    unittest.main()
