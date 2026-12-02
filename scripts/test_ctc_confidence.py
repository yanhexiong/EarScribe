import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "confidence", Path(__file__).with_name("calibrate-ctc-confidence.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ConfidenceTests(unittest.TestCase):
    def test_unverified_flags_are_not_counted_as_false_positives(self):
        ref = {
            "referenceRanges": [{"startMs": 0, "endMs": 1000, "fallback": False}] * 3,
            "verification": [
                {
                    "sentence": 0,
                    "headVerified": True,
                    "tailVerified": False,
                    "headVadErrorMs": 0,
                    "tailVadErrorMs": 0,
                },
                {
                    "sentence": 1,
                    "headVerified": True,
                    "tailVerified": False,
                    "headVadErrorMs": 0,
                    "tailVadErrorMs": 0,
                },
            ],
        }
        candidate = {
            "ranges": [
                {"startMs": 400, "endMs": 1000, "fallback": False},
                {"startMs": 0, "endMs": 1000, "fallback": False},
                {"startMs": 0, "endMs": 1000, "fallback": False},
            ],
            "confidenceRows": [
                {"sentence": i, "mandatoryReview": False, "confidence": 0.1}
                for i in range(3)
            ],
        }
        result = module.evaluate(ref, candidate, 0.5)
        self.assertEqual(result["recall"], 1)
        self.assertEqual(result["falsePositiveVerifiedSentences"], 1)
        self.assertEqual(result["flaggedUnverifiedSentences"], 1)


if __name__ == "__main__":
    unittest.main()
