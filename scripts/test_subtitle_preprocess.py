import importlib.util, unittest
from pathlib import Path
import numpy as np

spec = importlib.util.spec_from_file_location(
    "preprocess", Path(__file__).with_name("subtitle-image-preprocess.py")
)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class SubtitleCropTests(unittest.TestCase):
    def test_narrow_strip_retains_exact_top_eighty_percent(self):
        image = np.arange(45 * 1280 * 3, dtype=np.uint8).reshape(45, 1280, 3)
        np.testing.assert_array_equal(m.english_subtitle_strip(image), image[:36])

    def test_broad_tiny_and_disabled_crops_are_unchanged(self):
        for shape, enabled in [
            ((100, 1280, 3), True),
            ((20, 1280, 3), True),
            ((45, 1280, 3), False),
        ]:
            image = np.zeros(shape)
            self.assertIs(m.english_subtitle_strip(image, enabled), image)


if __name__ == "__main__":
    unittest.main()
