import unittest

from lease import conflicts, normalize_pattern


class NormalizeTests(unittest.TestCase):
    def test_normalizes_slashes_and_dots(self):
        self.assertEqual(normalize_pattern("  src\\API\\*.rs  "), "src/API/*.rs")
        self.assertEqual(normalize_pattern("src/./api/../api/x.rs"), "src/api/x.rs")
        self.assertEqual(normalize_pattern("src//api///x.rs"), "src/api/x.rs")

    def test_trailing_slash_becomes_globstar(self):
        self.assertEqual(normalize_pattern("src/"), "src/**")
        self.assertEqual(normalize_pattern("src/api/"), "src/api/**")

    def test_rejects_empty_absolute_and_escaping_patterns(self):
        for bad in ("", "   ", "/etc/passwd", "C:/repo/file.rs", "..", "../secret", "src/../../x"):
            with self.subTest(pattern=bad):
                with self.assertRaises(ValueError):
                    normalize_pattern(bad)


class ConflictTests(unittest.TestCase):
    def test_exact_and_wildcard_overlap(self):
        self.assertEqual(conflicts(["src/auth.rs"], ["src/auth.rs"]), ["src/auth.rs"])
        self.assertEqual(conflicts(["src/*.rs"], ["src/api/handler.rs"]), ["src/*.rs"])
        self.assertEqual(conflicts(["src/api/*.rs"], ["src/*.rs"]), ["src/api/*.rs"])

    def test_directory_trailing_slash(self):
        self.assertEqual(conflicts(["src/"], ["src/api/handler.rs"]), ["src/"])
        self.assertEqual(conflicts(["src/api/handler.rs"], ["src/"]), ["src/api/handler.rs"])

    def test_literal_directory_prefix(self):
        self.assertEqual(conflicts(["src/api"], ["src/api/handler.rs"]), ["src/api"])
        self.assertEqual(conflicts(["src/api/handler.rs"], ["src/api"]), ["src/api/handler.rs"])
        self.assertEqual(conflicts(["src/api"], ["src/api2/handler.rs"]), [])

    def test_case_sensitive_on_every_platform(self):
        self.assertEqual(conflicts(["Src/Api.rs"], ["src/api.rs"]), [])

    def test_order_and_deduplication(self):
        result = conflicts(
            ["src/*.rs", "README.md", "src/a.rs", "src/*.rs"],
            ["src/b.rs", "src/a.rs", "docs/guide.md"],
        )
        self.assertEqual(result, ["src/*.rs", "src/a.rs"])

    def test_non_overlapping(self):
        self.assertEqual(conflicts(["frontend/**"], ["src-tauri/**", "docs/**"]), [])


if __name__ == "__main__":
    unittest.main()
