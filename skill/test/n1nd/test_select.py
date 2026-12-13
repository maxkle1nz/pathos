import unittest

from n1nd.select_text import pick, headings


class SelectTests(unittest.TestCase):
    def test_lines_and_bytes(self):
        data = "á\r\nb\núltima".encode()
        self.assertEqual(pick(data, {}), (0, len(data)))
        self.assertEqual(data[slice(*pick(data, {"lines": [1, 2]}))], "á\r\nb\n".encode())
        self.assertEqual(pick(data, {"bytes": [0, 2]}), (0, 2))
        for pos in (1, 3):
            with self.assertRaises(ValueError):
                pick(data, {"bytes": [0, pos]})

    def test_sections_and_fences(self):
        data = b"# First\nbody\n```md\n# hidden\n```\n## Child\nx\n# Next\nend\n"
        self.assertEqual(headings(data), [(1, 1, "First"), (6, 2, "Child"), (8, 1, "Next")])
        self.assertEqual(data[slice(*pick(data, {"section": "First"}))], b"body\n```md\n# hidden\n```\n## Child\nx\n")
        with self.assertRaises(ValueError):
            pick(b"# A\n# A\n", {"section": "A"})

    def test_find_overlapping(self):
        with self.assertRaises(ValueError):
            pick(b"aaa", {"find": "aa"})
        self.assertEqual(pick("aéb".encode(), {"find": "é"}), (1, 3))

    def test_invalid_inputs(self):
        for data, spec in [(b"x", {"lines": [True, 1]}), (b"x", {"bytes": [0, 2]}),
                           (b"x\x00", {}), (b"\xff", {}), (b"x", {"find": ""}),
                           (b"x", {"other": 1}), (b"x", {"bytes": [0, 1], "find": "x"})]:
            with self.subTest(data=data, spec=spec), self.assertRaises(ValueError):
                pick(data, spec)


if __name__ == "__main__":
    unittest.main()
