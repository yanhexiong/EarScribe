import importlib.util
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

SPEC = importlib.util.spec_from_file_location(
    "single_model_ocr_eval", Path(__file__).with_name("evaluate-single-model-ocr.py")
)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Could not load OCR evaluator")
EVALUATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(EVALUATOR)

FULL_SPEC = importlib.util.spec_from_file_location(
    "single_model_ocr_full", Path(__file__).with_name("run-single-model-ocr-full.py")
)
EXPORT_SPEC = importlib.util.spec_from_file_location(
    "single_model_ocr_export", Path(__file__).with_name("export-single-model-ocr-reference.py")
)
if FULL_SPEC is None or FULL_SPEC.loader is None or EXPORT_SPEC is None or EXPORT_SPEC.loader is None:
    raise RuntimeError("Could not load full OCR evaluation scripts")
FULL = importlib.util.module_from_spec(FULL_SPEC)
FULL_SPEC.loader.exec_module(FULL)
EXPORT = importlib.util.module_from_spec(EXPORT_SPEC)
EXPORT_SPEC.loader.exec_module(EXPORT)


class SingleModelOcrScoringTests(unittest.TestCase):
    def test_word_normalization_matches_project_english_scoring(self):
        self.assertEqual(EVALUATOR.words("It’s a new Wi-Fi 6E device!"), ["it's", "a", "new", "wi", "fi", "6e", "device"])

    def test_mixed_recognition_lines_route_by_chinese_content(self):
        english, chinese = EVALUATOR.split_outputs(
            [
                {"text": "A new Apple TV is here"},
                {"text": "苹果新款电视来了"},
                {"text": "名叫HomeView"},
            ]
        )
        self.assertEqual(english, "A new Apple TV is here")
        self.assertEqual(chinese, "苹果新款电视来了名叫HomeView")

    def test_frame_metrics_keep_caption_error_and_empty_false_positive_counts(self):
        rows = [
            {
                "referenceEnglish": "A new Apple TV",
                "referenceChinese": "新款Apple电视",
                "english": "A new Apple TV",
                "chinese": "新款Apple电视",
            },
            {
                "referenceEnglish": "",
                "referenceChinese": "",
                "english": "Background OCR",
                "chinese": "背景文字",
            },
        ]
        result = EVALUATOR.summarize(rows)
        self.assertEqual(result["english"]["rate"], 0)
        self.assertEqual(result["chinese"]["rate"], 0)
        self.assertEqual(result["english"]["falsePositiveEmptySamples"], 1)
        self.assertEqual(result["chinese"]["falsePositiveEmptySamples"], 1)

    def test_character_scoring_uses_the_documented_han_range(self):
        self.assertEqual(EVALUATOR.han_chars("HomeView 名叫HomeView"), list("名叫"))

    def test_subtitle_visible_before_alignment_start_and_after_end(self):
        segments = [
            {
                "ordinal": 0,
                "startMs": 100,
                "endMs": 200,
                "english": "A caption.",
                "chinese": "字幕。",
            }
        ]
        rows = EVALUATOR.label_samples(
            [{"index": 0, "image": "before.jpg"}, {"index": 1, "image": "after.jpg"}],
            segments,
        )
        self.assertEqual([row["segmentOrdinal"] for row in rows], [0, 0])

    def test_candidate_model_type_is_reusable_and_overridable(self):
        self.assertEqual(
            EVALUATOR.resolve_model_type(Path("ch_PP-OCRv5_rec_server_infer.onnx")), "server"
        )
        self.assertEqual(
            EVALUATOR.resolve_model_type(Path("custom_model.onnx"), "mobile"), "mobile"
        )

    def test_full_candidate_parser_preserves_word_box_geometry(self):
        result = SimpleNamespace(
            txts=["A line"],
            scores=[0.91],
            boxes=[[[0, 0], [20, 0], [20, 8], [0, 8]]],
            word_results=[
                [
                    ("A", 0.9, [[0, 0], [5, 0], [5, 8], [0, 8]]),
                    ("line", 0.9, [[7, 0], [20, 0], [20, 8], [7, 8]]),
                ]
            ],
            elapse_list=[0.1, 0.02, 0.3],
        )
        self.assertEqual(
            FULL.parse_lines(result),
            [
                {
                    "text": "A line",
                    "confidence": 0.91,
                    "box": [[0, 0], [20, 0], [20, 8], [0, 8]],
                    "wordSpans": [
                        {"text": "A", "left": 0, "right": 5},
                        {"text": "line", "left": 7, "right": 20},
                    ],
                }
            ],
        )

    def test_export_requires_complete_plan_and_reads_only_checkpoint_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            database = root / "source.sqlite"
            output = root / "manifest.json"
            crop = root / "crop.jpg"
            crop.write_bytes(b"crop fixture")
            connection = sqlite3.connect(database)
            connection.executescript(
                """
                CREATE TABLE records (collection TEXT, id TEXT, json TEXT);
                CREATE TABLE record_payloads (
                  collection TEXT, record_id TEXT, kind TEXT, payload_key TEXT, json TEXT, position INTEGER
                );
                """
            )
            connection.execute(
                "INSERT INTO records VALUES (?, ?, ?)",
                ("jobs", "job-1", json.dumps({"input": {"materialId": "material-1"}})),
            )
            connection.execute(
                "INSERT INTO records VALUES (?, ?, ?)",
                ("videoSources", "material-1", json.dumps({"durationMs": 500})),
            )
            frames = [
                {
                    "atMs": index * 250,
                    "recognitionAtMs": 0,
                    "visualGroupStartMs": 0,
                    "lines": [],
                }
                for index in range(2)
            ]
            payloads = [
                (
                    "ocrKeyframePlan-v1",
                    {"entries": [{"atMs": 0, "startIndex": 0, "endIndex": 2, "filename": str(crop)}]},
                ),
                ("ocr-frames-model-video.mp4-0", frames),
                ("ocrPerformance", {"wallSeconds": 2.5}),
                ("textProcessingConfig", {"maxSentenceWords": 25, "splitOnCommas": True}),
            ]
            for position, (key, value) in enumerate(payloads):
                connection.execute(
                    "INSERT INTO record_payloads VALUES (?, ?, ?, ?, ?, ?)",
                    ("jobs", "job-1", "checkpoint", key, json.dumps(value), position),
                )
            connection.commit()
            connection.close()

            report = EXPORT.export_job(database, "job-1", output)
            self.assertEqual(report["sampledFrameCount"], 2)
            self.assertEqual(report["selectedFrameCount"], 1)
            self.assertEqual(report["durationMs"], 500)
            self.assertEqual(
                json.loads(output.read_text())["entries"][0]["imageSha256"],
                hashlib.sha256(b"crop fixture").hexdigest(),
            )


if __name__ == "__main__":
    unittest.main()
