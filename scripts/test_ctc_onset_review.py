"""Speech hints must distinguish brief noise, sustained speech and actual pauses."""

import unittest
from silero_vad_onnx import speech_regions


class OnsetRegions(unittest.TestCase):
    def test_brief_noise_is_not_a_speech_onset(self):
        self.assertEqual(speech_regions([0.9, 0.9] + [0] * 10, 12 * 512), [])

    def test_pauses_split_speech_and_tail_clamps_to_audio(self):
        values = [0] * 2 + [0.9] * 8 + [0] * 8 + [0.9] * 5
        regions = speech_regions(values, len(values) * 512 - 20)
        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[0], {"startMs": 64, "endMs": 320})
        self.assertEqual(regions[1]["endMs"], (len(values) * 512 - 20) / 16)

    def test_short_hesitation_does_not_split_one_utterance(self):
        values = [0.9] * 10 + [0] * 3 + [0.9] * 10
        self.assertEqual(len(speech_regions(values, len(values) * 512)), 1)


if __name__ == "__main__":
    unittest.main()
