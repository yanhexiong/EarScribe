"""Bounded ONNX English emissions; no Torch, API, transcript, or VAD reference."""

import argparse
import ctypes
import gc
import json
import resource
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf

p = argparse.ArgumentParser()
for name in ["audio", "model", "output"]:
    p.add_argument("--" + name, required=True)
p.add_argument("--seconds", type=int, default=20)
p.add_argument("--context", type=int, default=1)
p.add_argument("--threads", type=int, default=4)
p.add_argument("--no-prepack", action="store_true")
p.add_argument("--no-reuse", action="store_true")
p.add_argument("--limit-seconds", type=int)
p.add_argument("--trim-heap", action="store_true")
a = p.parse_args()
started = time.perf_counter()
audio, sr = sf.read(a.audio, dtype="float32")
assert sr == 16000 and audio.ndim == 1
if a.limit_seconds:
    audio = audio[: a.limit_seconds * sr]
opts = ort.SessionOptions()
opts.intra_op_num_threads = a.threads
opts.inter_op_num_threads = 1
opts.enable_cpu_mem_arena = False
opts.enable_mem_pattern = False
opts.enable_mem_reuse = not a.no_reuse
if a.no_prepack:
    opts.add_session_config_entry("session.disable_prepacking", "1")
session = ort.InferenceSession(a.model, opts, providers=["CPUExecutionProvider"])
load_peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
trim = getattr(ctypes.CDLL(None), "malloc_trim", None) if a.trim_heap else None
if trim:
    trim(0)
chunks, count = [], 0
for begin in range(0, len(audio), a.seconds * sr):
    end = min(len(audio), begin + a.seconds * sr)
    lo, hi = max(0, begin - a.context * sr), min(len(audio), end + a.context * sr)
    emission = session.run(None, {"audio": audio[lo:hi][None, :]})[0][0]
    chunks.append(
        emission[(begin - lo) // 320 : min(len(emission), (end - lo) // 320)].copy()
    )
    count += hi - lo
    del emission
    if trim:
        trim(0)
del session
gc.collect()
np.save(a.output, np.concatenate(chunks))
report = {
    "modelBytes": Path(a.model).stat().st_size,
    "threads": a.threads,
    "windowSeconds": a.seconds,
    "contextSeconds": a.context,
    "seconds": time.perf_counter() - started,
    "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
    "frames": sum(len(c) for c in chunks),
    "inputSeconds": len(audio) / sr,
    "inferenceSecondsOfAudio": count / sr,
    "cpuArena": False,
    "prepacking": not a.no_prepack,
    "memoryReuse": not a.no_reuse,
    "loadPeakRssMiB": load_peak,
    "trimHeap": bool(trim),
}
Path(a.output + ".json").write_text(json.dumps(report, indent=2))
print(json.dumps(report))
