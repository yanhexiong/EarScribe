"""Separate public audio with official htdemucs and measure independent Silero speech regions."""

import argparse
import json
import time
from pathlib import Path

import soundfile as sf
import torch
import torchaudio
from demucs.apply import apply_model
from demucs.pretrained import get_model
from silero_vad import get_speech_timestamps, load_silero_vad

p = argparse.ArgumentParser()
p.add_argument("--audio", required=True)
p.add_argument("--output", required=True)
p.add_argument("--device", default="cpu")
args = p.parse_args()
output = Path(args.output)
output.mkdir(parents=True, exist_ok=True)
torch.set_num_threads(4)
torch.manual_seed(0)
x, sr = sf.read(args.audio, dtype="float32", always_2d=True)
wave = torch.from_numpy(x.T)
started = time.perf_counter()
model = get_model("htdemucs")
model.eval()
if sr != model.samplerate:
    wave = torchaudio.functional.resample(wave, sr, model.samplerate)
if wave.shape[0] == 1:
    wave = wave.repeat(2, 1)
reference = wave.mean(0)
mean = reference.mean()
std = reference.std()
with torch.inference_mode():
    stems = (
        apply_model(
            model,
            ((wave - mean) / std)[None],
            device=args.device,
            shifts=1,
            split=True,
            overlap=0.25,
            progress=True,
        )[0]
        * std
        + mean
    )
vocals = stems[model.sources.index("vocals")].mean(0)
vocals = torchaudio.functional.resample(vocals, model.samplerate, 16000)
original = torchaudio.functional.resample(wave.mean(0), model.samplerate, 16000)
sf.write(output / "vocals.wav", vocals.cpu().numpy(), 16000, subtype="FLOAT")
sf.write(output / "original.wav", original.cpu().numpy(), 16000, subtype="FLOAT")
separation_seconds = time.perf_counter() - started
vad = load_silero_vad()
report = {
    "model": "htdemucs",
    "separationSeconds": separation_seconds,
    "device": args.device,
    "samples": len(vocals),
    "sampleRate": 16000,
    "speech": {},
}
for name, signal in [("original", original), ("vocals", vocals)]:
    tick = time.perf_counter()
    regions = get_speech_timestamps(
        signal.cpu(),
        vad,
        sampling_rate=16000,
        threshold=0.5,
        min_speech_duration_ms=100,
        min_silence_duration_ms=200,
        speech_pad_ms=0,
    )
    report["speech"][name] = {
        "seconds": time.perf_counter() - tick,
        "regions": [
            {"startMs": r["start"] / 16, "endMs": r["end"] / 16} for r in regions
        ],
    }
(output / "vad.json").write_text(json.dumps(report, indent=2))
print(json.dumps({k: v for k, v in report.items() if k != "speech"}))
