import importlib.util
import unittest
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location(
    "runtime", Path(__file__).with_name("english-ctc-runtime.py")
)
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)


class InputTests(unittest.TestCase):
    def test_public_hf_export_uses_processor_normalization(self):
        wave = np.array([0.1, 0.2, 0.4], dtype=np.float32)
        normalized = runtime.model_input(wave, "input_values")
        self.assertAlmostEqual(float(normalized.mean()), 0, places=5)
        self.assertAlmostEqual(float(normalized.var()), 1, places=4)
        np.testing.assert_array_equal(runtime.model_input(wave, "audio"), wave)

    def test_unknown_export_fails_instead_of_using_wrong_preprocessing(self):
        with self.assertRaises(ValueError):
            runtime.model_input(np.zeros(10), "unknown")

    def test_emission_class_count_matches_each_pinned_export(self):
        self.assertTrue(runtime.validate_emissions(np.zeros((2, 29), dtype=np.float32), "audio"))
        self.assertTrue(
            runtime.validate_emissions(np.zeros((2, 32), dtype=np.float32), "input_values")
        )
        self.assertFalse(
            runtime.validate_emissions(np.zeros((2, 32), dtype=np.float32), "audio")
        )
        self.assertFalse(
            runtime.validate_emissions(np.full((2, 29), np.nan, dtype=np.float32), "audio")
        )
        with self.assertRaises(ValueError):
            runtime.validate_emissions(np.zeros((2, 29), dtype=np.float32), "unknown")


class NormalizationOverrideTests(unittest.TestCase):
    def test_raw_hf_and_explicit_normalized_audio_are_distinct_audit_inputs(self):
        wave = np.array([0.1, 0.2, 0.4], dtype=np.float32)
        np.testing.assert_array_equal(
            runtime.model_input(wave, "input_values", False), wave
        )
        np.testing.assert_allclose(
            runtime.model_input(wave, "audio", True),
            runtime.model_input(wave, "input_values"),
        )
