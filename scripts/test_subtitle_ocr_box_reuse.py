import unittest

import numpy as np
from rapidocr.ch_ppocr_det.utils import TextDetOutput

from subtitle_ocr_box_reuse import DetectionBoxCache, ReuseTextDetector


class FakeDetector:
    def __init__(self):
        self.calls = 0

    def __call__(self, image):
        self.calls += 1
        return TextDetOutput(
            img=image,
            boxes=np.array([[[2, 2], [20, 2], [20, 8], [2, 8]]], dtype=np.float32),
            scores=(0.9,),
            elapse=0.02,
        )

    def set_threshold(self, value):
        return value


class DetectorBoxReuseTests(unittest.TestCase):
    def test_shared_cache_reuses_exact_en_frame_boxes_for_zh_and_changed_frames_redetect(self):
        cache = DetectionBoxCache(np, TextDetOutput)
        english_model = FakeDetector()
        chinese_model = FakeDetector()
        english = ReuseTextDetector(english_model, cache)
        chinese = ReuseTextDetector(chinese_model, cache)
        first = np.zeros((40, 480, 3), dtype=np.uint8)
        second = first.copy()
        second[0, 0] = 255

        detected_english = english(first)
        reused_chinese = chinese(first.copy())
        redetected_english = english(second)
        reused_chinese_next = chinese(second.copy())

        np.testing.assert_array_equal(detected_english.boxes, reused_chinese.boxes)
        np.testing.assert_array_equal(redetected_english.boxes, reused_chinese_next.boxes)
        self.assertEqual(english_model.calls, 2)
        self.assertEqual(chinese_model.calls, 0)
        self.assertEqual(english.calls, 2)
        self.assertEqual(chinese.reuses, 2)

    def test_dimensions_and_empty_detections_never_reuse_boxes(self):
        class EmptyDetector(FakeDetector):
            def __call__(self, image):
                self.calls += 1
                return TextDetOutput(img=image, boxes=None, scores=None, elapse=0.02)

        detector = EmptyDetector()
        cache = DetectionBoxCache(np, TextDetOutput)
        reuse = ReuseTextDetector(detector, cache)

        reuse(np.zeros((40, 480, 3), dtype=np.uint8))
        reuse(np.zeros((40, 480, 3), dtype=np.uint8))

        self.assertEqual(detector.calls, 2)
        self.assertEqual(reuse.reuses, 0)

        detector = FakeDetector()
        reuse = ReuseTextDetector(detector, DetectionBoxCache(np, TextDetOutput))
        reuse(np.zeros((40, 480, 3), dtype=np.uint8))
        reuse(np.zeros((60, 480, 3), dtype=np.uint8))

        self.assertEqual(detector.calls, 2)
        self.assertEqual(reuse.reuses, 0)


if __name__ == "__main__":
    unittest.main()
