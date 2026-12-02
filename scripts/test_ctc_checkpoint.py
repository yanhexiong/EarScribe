import unittest

import numpy as np
from ctc_checkpoint import align_checkpoint
from ctc_numpy import align_ctc


class CheckpointTests(unittest.TestCase):
    def test_exact_standard_ctc_path_across_checkpoint_boundaries(self):
        for seed in range(5):
            x = np.random.default_rng(seed).normal(size=(40, 5)).astype(np.float32)
            target = [1, 2, 2, 3, 4, 1]
            expected, _ = align_ctc(x, target)
            actual = align_checkpoint(x, target, [1, 3, 5], checkpoint_frames=7)
            self.assertEqual(actual["spans"], expected)

    def test_star_can_absorb_untranscribed_speech_between_words(self):
        x = np.full((8, 4), -12, dtype=np.float32)
        x[:, 3] = 12
        x[0, 1] = 24
        x[-1, 2] = 24
        r = align_checkpoint(
            x, [1, 2], [0, 1], [0, 1], star_penalty=0.5, checkpoint_frames=3
        )
        self.assertEqual(r["spans"], [(0, 1), (7, 8)])
        self.assertEqual(len(r["starFrames"]), 6)

    def test_skip_is_a_whole_word_and_consecutive_skips_work(self):
        x = np.full((4, 5), -20, dtype=np.float32)
        x[0, 1] = 20
        x[1:3, 0] = 20
        x[3, 4] = 20
        r = align_checkpoint(
            x, [1, 2, 3, 4], [0, 1, 2, 3], skip_penalty=2, checkpoint_frames=2
        )
        self.assertEqual(r["spans"], [(0, 1), None, None, (3, 4)])

    def test_compiled_recurrence_preserves_numpy_paths_with_star_and_skip(self):
        for seed in range(4):
            x = np.random.default_rng(seed).normal(size=(50, 5)).astype(np.float32)
            for star, skip in [(None, None), (0.5, 8), (1, 2)]:
                args = {
                    "star_penalty": star,
                    "skip_penalty": skip,
                    "checkpoint_frames": 9,
                }
                expected = align_checkpoint(
                    x, [1, 2, 2, 3, 4, 1], [1, 3, 5], [1, 2], **args
                )
                actual = align_checkpoint(
                    x, [1, 2, 2, 3, 4, 1], [1, 3, 5], [1, 2], backend="numba", **args
                )
                self.assertEqual(actual["spans"], expected["spans"])
                self.assertEqual(actual["starFrames"], expected["starFrames"])


if __name__ == "__main__":
    unittest.main()
