import time
import unittest

import numpy as np

from ctc_emissions import frame_range_for_ms, infer_windows, slice_emissions, window_ranges


class WindowSchedulingTests(unittest.TestCase):
    def test_parallel_windows_are_stitched_in_source_order(self):
        ranges = [(0, 1), (1, 2), (2, 3), (3, 4)]

        def infer(bounds):
            begin, end = bounds
            time.sleep((3 - begin) * 0.001)
            return np.arange(begin, end, dtype=np.float32)[:, None]

        serial = infer_windows(ranges, infer, workers=1)
        for workers in (2, 4, 8):
            parallel = infer_windows(ranges, infer, workers=workers)
            np.testing.assert_array_equal(parallel, serial)

    def test_production_windows_keep_context_trim_boundaries(self):
        self.assertEqual(window_ranges(0), [])
        self.assertEqual(window_ranges(320000), [(0, 320000)])
        self.assertEqual(window_ranges(320001), [(0, 320000), (320000, 320001)])

    def test_invalid_worker_budget_fails_before_scheduling(self):
        with self.assertRaisesRegex(ValueError, "worker count"):
            infer_windows([(0, 1)], lambda bounds: np.zeros((1, 2)), workers=0)

    def test_partial_ranges_slice_the_same_absolute_twenty_ms_grid(self):
        whole = np.arange(100, dtype=np.float32)[:, None]
        full, full_offset = slice_emissions(whole, {"startMs": 0, "endMs": 2000})
        self.assertEqual(full_offset, 0)
        np.testing.assert_array_equal(full, whole)
        selected, offset = slice_emissions(whole, {"startMs": 101, "endMs": 251})
        self.assertEqual(offset, 5)
        np.testing.assert_array_equal(selected[:, 0], np.arange(5, 13, dtype=np.float32))
        self.assertEqual(frame_range_for_ms(0, 20, 100), (0, 1))
        self.assertEqual(frame_range_for_ms(20_001, 20_041, 2000), (1000, 1003))
        with self.assertRaisesRegex(ValueError, "invalid"):
            frame_range_for_ms(20, 20, 100)


if __name__ == "__main__":
    unittest.main()
