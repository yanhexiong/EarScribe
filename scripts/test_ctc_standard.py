import unittest

import numpy as np
from ctc_numpy import align_ctc
from ctc_standard import align_standard, retained_frame_range


class StandardCtcTests(unittest.TestCase):
    def test_context_is_removed_without_a_gap_or_duplicate_global_frame(self):
        self.assertEqual(retained_frame_range(0, 320000, 0, 1049), (0, 1000))
        self.assertEqual(retained_frame_range(320000, 640000, 304000, 1099), (50, 1050))
        self.assertEqual(retained_frame_range(640000, 680000, 624000, 174), (50, 174))

    def test_checkpoint_does_not_change_absolute_frames_or_repeated_letters(self):
        for seed in range(5):
            x = np.random.default_rng(seed).normal(size=(100, 5)).astype(np.float32)
            target = [1, 2, 2, 3, 4, 1] * 3
            expected, _ = align_ctc(x, target)
            self.assertEqual(align_standard(x, target, checkpoint_frames=13), expected)


if __name__ == "__main__":
    unittest.main()
