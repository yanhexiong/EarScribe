import unittest

import numpy as np
from ctc_numpy import align_ctc, window_boundary_ms


class CtcTests(unittest.TestCase):
    def test_repeated_letters_require_a_blank(self):
        emissions = np.array([[0, 9], [9, 0], [0, 9]], dtype=np.float32)
        spans, _ = align_ctc(emissions, [1, 1])
        self.assertEqual(spans, [(0, 1), (2, 3)])
        with self.assertRaises(ValueError):
            align_ctc(emissions[:2], [1, 1])

    def test_free_context_finds_target_without_pinning_to_window_start(self):
        emissions = np.full((8, 4), -10, dtype=np.float32)
        emissions[:, 3] = 10
        emissions[3, 1] = 20
        emissions[4, 2] = 20
        spans, _ = align_ctc(emissions, [1, 2], free_context=True)
        self.assertEqual(spans, [(3, 4), (4, 5)])

    def test_seek_offset_maps_to_original_audio_without_seconds_rounding(self):
        self.assertEqual(window_boundary_ms(25, 123456), 8216)
        self.assertEqual(window_boundary_ms(0, 0), 0)


if __name__ == "__main__":
    unittest.main()
