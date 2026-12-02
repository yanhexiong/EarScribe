"""Local ASR anchors for DTW-RA only; these are NOT the MMS/VAD evaluation reference."""

import argparse
import json
import time
from pathlib import Path

from faster_whisper import WhisperModel

p = argparse.ArgumentParser()
for k in ["audio", "model", "output"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--device-index", type=int, default=0)
a = p.parse_args()
started = time.perf_counter()
model = WhisperModel(
    a.model,
    device="cuda",
    device_index=a.device_index,
    compute_type="float16",
    cpu_threads=4,
)
segments, info = model.transcribe(
    a.audio,
    language="en",
    word_timestamps=True,
    beam_size=5,
    condition_on_previous_text=False,
)
words = []
for s in segments:
    for w in s.words or []:
        words.append(
            {
                "word": w.word.strip(),
                "startMs": round(w.start * 1000),
                "endMs": round(w.end * 1000),
            }
        )
report = {
    "engine": "faster-whisper-large-v3 ASR for DTW-RA only",
    "seconds": time.perf_counter() - started,
    "words": words,
}
Path(a.output).write_text(json.dumps(report, indent=2))
print(json.dumps({"seconds": report["seconds"], "words": len(words)}))
