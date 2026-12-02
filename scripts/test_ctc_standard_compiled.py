import unittest
from unittest.mock import patch

import numpy as np

from ctc_standard import align_standard, align_standard_numpy
from ctc_standard_compiled import align_standard_compiled


class CompiledStandardCtcTests(unittest.TestCase):
    def assert_matches_numpy(self, logits, target, checkpoints=(1, 7, 256)):
        for checkpoint in checkpoints:
            self.assertEqual(
                align_standard_compiled(logits, target, checkpoint),
                align_standard_numpy(logits, target, checkpoint),
                (checkpoint, target),
            )

    def test_random_float_logits_and_repeated_targets(self):
        for seed in range(24):
            rng = np.random.default_rng(seed)
            logits = rng.normal(size=(32 + seed, 7)).astype(np.float32)
            target = rng.integers(1, 7, size=4 + seed % 6, dtype=np.int32)
            self.assert_matches_numpy(logits, target)

    def test_discrete_ties_and_blank_repeats(self):
        values = np.array([-4, -2, 0, 0, 2, 4], dtype=np.float32)
        for seed in range(16):
            rng = np.random.default_rng(seed)
            logits = rng.choice(values, size=(48, 5)).astype(np.float32)
            self.assert_matches_numpy(logits, [1, 1, 2, 3, 3, 1])

    def test_all_ties_and_extreme_finite_logits(self):
        self.assert_matches_numpy(
            np.zeros((64, 4), dtype=np.float32), [1, 1, 2, 1, 2]
        )
        extreme = np.array(
            [[1e20, -1e20, 1e20], [-1e20, 1e20, -1e20], [1e20, -1e20, 1e20]] * 20,
            dtype=np.float32,
        )
        self.assert_matches_numpy(extreme, [1, 2] * 8, (1, 11, 256))

    def test_unreachable_path_has_same_failure(self):
        logits = np.full((4, 3), -np.inf, dtype=np.float32)
        logits[:, 0] = 0
        for aligner in (align_standard_numpy, align_standard_compiled):
            with self.assertRaisesRegex(ValueError, 'No complete standard CTC path'):
                aligner(logits, [1], 2)

    def test_missing_numba_falls_back_to_numpy(self):
        logits = np.zeros((12, 3), dtype=np.float32)
        target = [1, 2]
        original_import = __import__

        def without_numba(name, *args, **kwargs):
            if name == 'ctc_standard_compiled':
                raise ModuleNotFoundError("No module named 'numba'", name='numba')
            return original_import(name, *args, **kwargs)

        with patch('builtins.__import__', side_effect=without_numba):
            self.assertEqual(align_standard(logits, target), align_standard_numpy(logits, target))

    def test_compiled_algorithm_errors_are_not_hidden(self):
        logits = np.zeros((12, 3), dtype=np.float32)
        with patch(
            'ctc_standard_compiled.align_standard_compiled',
            side_effect=ValueError('compiled algorithm failed'),
        ):
            with self.assertRaisesRegex(ValueError, 'compiled algorithm failed'):
                align_standard(logits, [1, 2])


if __name__ == '__main__':
    unittest.main()
