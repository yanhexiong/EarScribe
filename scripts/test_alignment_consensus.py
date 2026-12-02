import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location(
    "scorer", pathlib.Path(__file__).with_name("score-alignment-consensus.py")
)
scorer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scorer)


class ConsensusTests(unittest.TestCase):
    def test_both_endpoints_required(self):
        a = {"word": "cat", "startMs": 100, "endMs": 300}
        self.assertTrue(scorer.trusted(a, dict(a, startMs=180, endMs=380)))
        self.assertFalse(scorer.trusted(a, dict(a, endMs=381)))
        self.assertFalse(scorer.trusted(a, dict(a, startMs=None)))
        self.assertFalse(scorer.trusted(a, dict(a, word="cats")))

    def test_no_reference_is_not_zero_errors(self):
        self.assertIsNone(scorer.summarize([])["headCuts"])

    def test_thirty_ms_cut_threshold(self):
        r = scorer.summarize(
            [
                {"startErrorMs": 30, "endErrorMs": -30},
                {"startErrorMs": 31, "endErrorMs": -31},
            ]
        )
        self.assertEqual((r["headCuts"], r["tailCuts"]), (1, 1))


if __name__ == "__main__":
    unittest.main()
