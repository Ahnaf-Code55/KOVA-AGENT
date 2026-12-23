import os
import tempfile
import unittest
from pathlib import Path

from slicer import SliceError, read_slice


class SliceReaderTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        self.root = self.base / "repo"
        (self.root / "docs").mkdir(parents=True)
        (self.root / "docs" / "guide.txt").write_text(
            "alpha\nbeta\ngamma\ndelta\nepsilon\n", encoding="utf-8"
        )
        (self.base / "secret.txt").write_text("TOP SECRET\n", encoding="utf-8")

    def tearDown(self):
        self._tmp.cleanup()

    def test_valid_slice_is_numbered(self):
        result = read_slice(str(self.root), "docs/guide.txt", 2, 4)
        self.assertEqual(result, ["2: beta", "3: gamma", "4: delta"])

    def test_clamps_range_and_caps_lines(self):
        self.assertEqual(
            read_slice(str(self.root), "docs/guide.txt", 0, 99)[0], "1: alpha"
        )
        self.assertEqual(
            read_slice(str(self.root), "docs/guide.txt", 0, 99)[-1], "5: epsilon"
        )
        self.assertEqual(read_slice(str(self.root), "docs/guide.txt", 4, 2), [])
        self.assertEqual(read_slice(str(self.root), "docs/guide.txt", 9, 12), [])

        many = self.root / "many.txt"
        many.write_text("\n".join(f"line {i}" for i in range(500)), encoding="utf-8")
        capped = read_slice(str(self.root), "many.txt", 1, 500)
        self.assertEqual(len(capped), 400)
        self.assertEqual(capped[-1], "400: line 399")

    def test_rejects_traversal_and_absolute_paths(self):
        bad_paths = [
            "../secret.txt",
            "docs/../../secret.txt",
            "docs/../guide.txt",
            "..\\secret.txt",
            str(self.base / "secret.txt"),
            "C:\\Windows\\win.ini",
            "",
            "   ",
            "docs/guide.txt\x00.png",
        ]
        for bad in bad_paths:
            with self.subTest(path=bad):
                with self.assertRaises(SliceError):
                    read_slice(str(self.root), bad, 1, 2)

    def test_rejects_missing_and_directories(self):
        with self.assertRaises(SliceError):
            read_slice(str(self.root), "docs/missing.txt", 1, 2)
        with self.assertRaises(SliceError):
            read_slice(str(self.root), "docs", 1, 2)

    def test_rejects_symlink_escape_when_supported(self):
        link = self.root / "docs" / "escape.txt"
        try:
            os.symlink(self.base / "secret.txt", link)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks are not available for this user")
        with self.assertRaises(SliceError):
            read_slice(str(self.root), "docs/escape.txt", 1, 2)


if __name__ == "__main__":
    unittest.main()
