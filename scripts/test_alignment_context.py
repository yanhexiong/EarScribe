import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "audit", Path(__file__).with_name("audit-independent-alignment.py")
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class ContextTests(unittest.TestCase):
    def test_target_is_not_first_requested_word_of_noninitial_chunk(self):
        sentences = [{"startMs": i * 4000, "endMs": (i + 1) * 4000} for i in range(10)]
        ids, start, end = audit.context_window(sentences, [4, 5], 40)
        self.assertEqual(ids, [3, 4, 5, 6])
        self.assertGreaterEqual(sentences[4]["startMs"] / 1000 - start, 3)
        self.assertEqual((start, end), (9, 31))

    def test_bounds_and_minimum_context(self):
        sentences = [{"startMs": 0, "endMs": 3000}]
        self.assertEqual(audit.context_window(sentences, [0], 3), ([0], 0, 3))
        with self.assertRaises(ValueError):
            audit.context_window(sentences, [0], 3, 1)


if __name__ == "__main__":
    unittest.main()
