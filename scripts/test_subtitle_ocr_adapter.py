"""Exercise the adapter's actual crop-word extraction without loading OCR model weights."""

import ast
import re
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
import cv2
import numpy as np
from subtitle_ocr_pool import configured_cpu_budget

source = ast.parse(Path(__file__).with_name("subtitle-ocr.py").read_text())
fn = next(
    n for n in source.body if isinstance(n, ast.FunctionDef) and n.name == "recognize"
)
wall_profile_fn = next(
    n
    for n in source.body
    if isinstance(n, ast.FunctionDef) and n.name == "finish_request_profile"
)
recognize_request_fn = next(
    n
    for n in source.body
    if isinstance(n, ast.FunctionDef) and n.name == "recognize_request"
)
lines_from_result_fn = next(
    n for n in source.body if isinstance(n, ast.FunctionDef) and n.name == "lines_from_result"
)


class SubtitleAdapterTests(unittest.TestCase):
    def test_cpu_thread_count_is_configurable_and_bounded(self):
        self.assertEqual(configured_cpu_budget("2", 16), 2)
        self.assertEqual(configured_cpu_budget("0", 16), 8)
        self.assertEqual(configured_cpu_budget("-1", 16), 8)
        self.assertEqual(configured_cpu_budget("  ", 16), 8)
        self.assertEqual(configured_cpu_budget("2.5", 16), 8)
        self.assertEqual(configured_cpu_budget("32", 8), 8)
        self.assertEqual(configured_cpu_budget("invalid", 8), 4)

    def test_request_wall_clock_is_distinct_from_sum_of_model_timings(self):
        ns = {"time": SimpleNamespace(perf_counter=lambda: 7.25)}
        exec(
            compile(
                ast.Module(body=[wall_profile_fn], type_ignores=[]),
                "subtitle-ocr.py",
                "exec",
            ),
            ns,
        )
        profile = ns["finish_request_profile"](
            {"totalSeconds": 0.42}, 7.0
        )
        self.assertEqual(profile, {"totalSeconds": 0.42, "wallSeconds": 0.25})

    def test_each_ocr_request_calls_english_once_and_chinese_once_only_when_bilingual(self):
        english_line = {"text": "Hello there.", "confidence": 0.99, "box": []}
        chinese_line = {"text": "你好。", "confidence": 0.99, "box": []}
        calls = []

        def recognize(engine, path, *options):
            calls.append((engine, path, options))
            return {"english": [english_line], "chinese": [chinese_line]}[engine]

        namespace = {
            "recognize": recognize,
            "re": re,
            "time": time,
            "same_line": lambda _a, _b: False,
        }
        exec(
            compile(
                ast.Module(body=[recognize_request_fn], type_ignores=[]),
                "subtitle-ocr.py",
                "exec",
            ),
            namespace,
        )
        result = namespace["recognize_request"](
            {"path": "frame.jpg"}, ("english", "chinese"), {}
        )
        self.assertEqual(result, [english_line])
        self.assertEqual(calls, [("english", "frame.jpg", (False, False, True, {}))])

        calls.clear()
        result = namespace["recognize_request"](
            {"path": "frame.jpg", "bilingual": True}, ("english", "chinese"), {}
        )
        self.assertEqual(result, [english_line, chinese_line])
        self.assertEqual(
            calls,
            [
                ("english", "frame.jpg", (False, False, True, {})),
                ("chinese", "frame.jpg", (False, False, False, {})),
            ],
        )

    def namespace(self):
        ns = {
            "time": time,
            "profile": dict(
                images=0,
                totalSeconds=0,
                detectionSeconds=0,
                classificationSeconds=0,
                recognitionSeconds=0,
            ),
        }
        exec(
            compile(
                ast.Module(body=[fn, lines_from_result_fn], type_ignores=[]),
                "subtitle-ocr.py",
                "exec",
            ),
            ns,
        )
        return ns

    def test_preserves_word_order_real_boxes_and_profiles_crop(self):
        ns = self.namespace()

        def engine(image, return_word_box=False):
            self.assertEqual(image.shape[:2], (32, 100))
            self.assertTrue(return_word_box)
            return SimpleNamespace(
                elapse_list=[0.1, 0.01, 0.2],
                word_results=[
                    (),
                    (
                        ("a", 0.99, [[1, 3], [12, 3], [12, 29], [1, 29]]),
                        ("card", 0.98, [[20, 1], [60, 1], [60, 30], [20, 30]]),
                    ),
                    (),
                ],
            )

        with tempfile.TemporaryDirectory() as folder:
            path = str(Path(folder) / "frame.jpg")
            cv2.imwrite(path, np.zeros((40, 100, 3), dtype=np.uint8))
            result = ns["recognize"](
                engine, path, supplemental=True, request_profile=ns["profile"]
            )
        self.assertEqual([w["text"] for w in result], ["a", "card"])
        self.assertEqual(result[0]["box"][0], [1, 3])
        self.assertEqual(ns["profile"]["images"], 1)
        self.assertEqual(ns["profile"]["detectionSeconds"], 0.1)

    def test_line_word_spans_follow_text_and_drop_on_mismatch(self):
        ns = self.namespace()
        box = np.array([[28, 1], [1033, 1], [1033, 40], [28, 40]], dtype=np.float32)

        def engine(path, return_word_box=False):
            self.assertTrue(return_word_box)
            return SimpleNamespace(
                elapse_list=[0.1, 0.01, 0.2],
                txts=(" to  thebut we", "other line"),
                scores=(0.97, 0.9),
                boxes=(box, box),
                word_results=(
                    (
                        ("to", 0.9, [[36, 1], [54, 1], [54, 40], [36, 40]]),
                        ("thebut", 0.9, [[125, 1], [194, 1], [194, 40], [125, 40]]),
                        ("we", 0.9, [[203, 1], [236, 1], [236, 40], [203, 40]]),
                    ),
                    (("different", 0.9, [[1, 1], [9, 1], [9, 9], [1, 9]]),),
                ),
            )

        lines = ns["recognize"](
            engine, "unused", word_spans=True, request_profile=ns["profile"]
        )
        self.assertEqual(
            lines[0]["words"],
            [["to", 36.0, 54.0], ["thebut", 125.0, 194.0], ["we", 203.0, 236.0]],
        )
        self.assertNotIn("words", lines[1])

    def test_empty_detection_keeps_image_accounting(self):
        ns = self.namespace()
        result = ns["recognize"](
            lambda *args, **kw: SimpleNamespace(txts=None, elapse_list=None),
            "unused",
            request_profile=ns["profile"],
        )
        self.assertEqual(result, [])
        self.assertEqual(ns["profile"]["images"], 1)
        self.assertEqual(ns["profile"]["recognitionSeconds"], 0)


if __name__ == "__main__":
    unittest.main()
