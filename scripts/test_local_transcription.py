import importlib.util
import io
import json
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("local-transcription.py")
spec = importlib.util.spec_from_file_location("local_transcription_worker", SCRIPT)
worker = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = worker
spec.loader.exec_module(worker)


class FasterWhisperBoundaryTests(unittest.TestCase):
    def run_with_fake_words(self, words, text):
        class FakeModel:
            def __init__(self, _model_dir, **_options):
                pass

            def transcribe(self, _audio_path, **_options):
                segment = SimpleNamespace(text=text, start=0.0, end=1.0, words=words)
                return iter([segment]), SimpleNamespace(duration=1.0, language="en")

        previous = sys.modules.get("faster_whisper")
        sys.modules["faster_whisper"] = types.SimpleNamespace(WhisperModel=FakeModel)
        try:
            with tempfile.TemporaryDirectory() as directory:
                model_dir = Path(directory) / "model"
                model_dir.mkdir()
                audio_path = Path(directory) / "clip.wav"
                audio_path.write_bytes(b"fixture")
                return worker.handle_request(
                    {
                        "id": "task-words",
                        "modelDir": str(model_dir),
                        "audioPath": str(audio_path),
                        "modelId": "small.en",
                        "language": "en",
                    },
                    lambda _event: None,
                )
        finally:
            if previous is None:
                sys.modules.pop("faster_whisper", None)
            else:
                sys.modules["faster_whisper"] = previous

    def test_cpu_int8_local_model_emits_progress_and_word_timestamps(self):
        observed = {}

        class FakeModel:
            def __init__(self, model_dir, **options):
                observed["model_dir"] = model_dir
                observed["options"] = options

            def transcribe(self, audio_path, **options):
                observed["audio_path"] = audio_path
                observed["transcribe"] = options
                words = [
                    SimpleNamespace(word="Hello", start=0.0, end=0.4, probability=0.95),
                    SimpleNamespace(word=" world.", start=0.4, end=0.9, probability=0.99),
                ]
                return iter(
                    [
                        SimpleNamespace(
                            text=" Hello world.",
                            start=0.0,
                            end=0.9,
                            words=words,
                        )
                    ]
                ), SimpleNamespace(duration=1.0, language="en")

        previous = sys.modules.get("faster_whisper")
        sys.modules["faster_whisper"] = types.SimpleNamespace(WhisperModel=FakeModel)
        previous_threads = worker.os.environ.get("LISTENING_OCR_CPU_THREADS")
        worker.os.environ["LISTENING_OCR_CPU_THREADS"] = "4"
        try:
            with tempfile.TemporaryDirectory() as directory:
                model_dir = Path(directory) / "model"
                model_dir.mkdir()
                audio_path = Path(directory) / "clip.mp3"
                audio_path.write_bytes(b"fixture")
                progress = []
                result = worker.handle_request(
                    {
                        "id": "task-1",
                        "modelDir": str(model_dir),
                        "audioPath": str(audio_path),
                        "modelId": "small.en",
                        "language": "en",
                    },
                    progress.append,
                )
        finally:
            if previous is None:
                sys.modules.pop("faster_whisper", None)
            else:
                sys.modules["faster_whisper"] = previous
            if previous_threads is None:
                worker.os.environ.pop("LISTENING_OCR_CPU_THREADS", None)
            else:
                worker.os.environ["LISTENING_OCR_CPU_THREADS"] = previous_threads

        self.assertEqual(observed["model_dir"], str(model_dir))
        self.assertEqual(observed["audio_path"], str(audio_path))
        self.assertEqual(observed["options"], {
            "device": "cpu",
            "compute_type": "int8",
            "cpu_threads": 4,
            "num_workers": 1,
            "local_files_only": True,
        })
        self.assertEqual(observed["transcribe"], {
            "language": "en",
            "task": "transcribe",
            "beam_size": 5,
            "word_timestamps": True,
            "vad_filter": False,
        })
        self.assertEqual(result["text"], "Hello world.")
        self.assertEqual(result["words"], [
            {"text": "Hello", "startMs": 0, "endMs": 400, "confidence": 0.95},
            {"text": "world.", "startMs": 400, "endMs": 900, "confidence": 0.99},
        ])
        self.assertEqual([item["stage"] for item in progress], ["loading", "model_loaded", "transcribing"])
        self.assertEqual(progress[-1]["completedMs"], 900)

    def test_rejects_missing_model_or_audio_paths_before_model_import(self):
        with self.assertRaisesRegex(RuntimeError, "本地模型文件目录不存在"):
            worker.handle_request(
                {
                    "id": "task-1",
                    "modelDir": "/missing/model",
                    "audioPath": "/missing/audio.mp3",
                    "modelId": "small.en",
                    "language": "en",
                },
                lambda _event: None,
            )

    def test_preserves_zero_duration_words_with_a_minimum_one_millisecond_interval(self):
        result = self.run_with_fake_words(
            [SimpleNamespace(word="zero", start=0.25, end=0.25, probability=0.9)],
            "zero",
        )

        self.assertEqual(
            result["words"],
            [{"text": "zero", "startMs": 250, "endMs": 251, "confidence": 0.9}],
        )

    def test_rejects_invalid_word_times_instead_of_silently_dropping_the_word(self):
        for start, end, message in [
            (0.5, 0.4, "结束时间早于开始时间"),
            (float("nan"), 0.4, "不是有限数值"),
        ]:
            with self.subTest(start=start, end=end):
                with self.assertRaisesRegex(RuntimeError, message):
                    self.run_with_fake_words(
                        [SimpleNamespace(word="kept", start=start, end=end, probability=0.9)],
                        "kept",
                    )

    def test_hides_untranslated_library_errors_behind_a_chinese_actionable_message(self):
        output = io.StringIO()
        with patch.object(worker.sys, "stdin", io.StringIO('{"id":"task-1"}\n')):
            with patch.object(worker, "handle_request", side_effect=RuntimeError("model path failed")):
                with redirect_stdout(output):
                    worker.main()

        response = json.loads(output.getvalue())
        self.assertEqual(response["id"], "task-1")
        self.assertIn("本地语音识别失败", response["error"])
        self.assertNotIn("model path", response["error"])


if __name__ == "__main__":
    unittest.main()
