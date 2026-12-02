"""Regression checks for the fourth-round scorer, not accuracy benchmarks."""

import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "mms_vad", Path(__file__).with_name("audit-mms-vad-reference.py")
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class MmsVadReferenceTests(unittest.TestCase):
    def test_mms_is_not_rejected_for_subtitle_drift(self):
        doc = {
            "durationMs": 10000,
            "sentences": [{"text": "Hello world", "startMs": 0, "endMs": 1000}],
        }
        words = [
            {"sentence": 0, "wordIndex": 0, "startMs": 4000, "endMs": 4400},
            {"sentence": 0, "wordIndex": 1, "startMs": 4500, "endMs": 4900},
        ]
        result = audit.ranges_from_mms(doc, {"words": words})
        self.assertFalse(result[0]["fallback"])
        self.assertEqual(result[0]["startMs"], 4000)
        self.assertTrue(audit.ranges_from_mms(doc, {"words": words[:1]})[0]["fallback"])
        words[0]["endMs"] = words[0]["startMs"]
        self.assertTrue(audit.ranges_from_mms(doc, {"words": words})[0]["fallback"])

    def test_empty_reference_does_not_report_zero_cuts(self):
        result = audit.score([], [], [])
        self.assertIsNone(result["headCuts"])
        self.assertIsNone(result["tailCuts"])
        self.assertIsNone(result["p95AbsMs"])

    def test_cut_tolerance_is_strictly_more_than_30_ms(self):
        refs = [{"startMs": 100, "endMs": 1000}] * 2
        ranges = [
            {"startMs": 130, "endMs": 970, "fallback": False},
            {"startMs": 131, "endMs": 969, "fallback": True},
        ]
        result = audit.score(ranges, refs, [0, 1])
        self.assertEqual((result["headCuts"], result["tailCuts"]), (1, 1))
        self.assertEqual(result["fallbacks"], 1)

    def test_padding_clamps_to_integer_midpoint_without_overlap(self):
        ranges = [
            {"startMs": 20, "endMs": 100, "fallback": False},
            {"startMs": 151, "endMs": 220, "fallback": False},
        ]
        result = audit.protected(ranges, 250)
        self.assertEqual((result[0]["startMs"], result[0]["endMs"]), (0, 125))
        self.assertEqual((result[1]["startMs"], result[1]["endMs"]), (126, 250))
        overlap = [dict(ranges[0], endMs=170), ranges[1]]
        self.assertEqual(audit.protected(overlap, 250), overlap)


if __name__ == "__main__":
    unittest.main()
