"""Sequential real pipeline with process-tree RSS sampling; no API/user configuration.

Measures inference, compiled CTC and required DTW diagnostics together. Source
audio is already 16kHz mono; decoding/resampling is not included.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["audio", "model", "metadata", "transcript", "parameters", "output"]:
    p.add_argument("--" + k, required=True)
a = p.parse_args()
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
params = json.loads(Path(a.parameters).read_text())["selected"]
started = time.perf_counter()
peak = 0
stages = {}
stage_peaks = {}
cache_was_new = not (out / "numba-cache").exists()
env = {
    **os.environ,
    "MALLOC_ARENA_MAX": "2",
    "NUMBA_CACHE_DIR": str(out / "numba-cache"),
}


def rss_tree(pid):
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        kb = next(
            int(line.split()[1])
            for line in status.splitlines()
            if line.startswith("VmRSS:")
        )
        children = Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
        return kb + sum(rss_tree(int(c)) for c in children)
    except (OSError, StopIteration):
        return 0


def run(name, command):
    global peak
    tick = time.perf_counter()
    stage_peak = 0
    with (out / (name + ".log")).open("w") as log:
        proc = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, env=env)
        while proc.poll() is None:
            rss = rss_tree(os.getpid())
            peak = max(peak, rss)
            stage_peak = max(stage_peak, rss)
            time.sleep(0.02)
        if proc.returncode:
            raise RuntimeError(f"{name} failed; see local log")
    stages[name] = time.perf_counter() - tick
    stage_peaks[name] = stage_peak / 1024


emissions = out / "emissions.npy"
run(
    "inference",
    [
        sys.executable,
        "scripts/extract-ctc-emissions.py",
        "--audio",
        a.audio,
        "--model",
        a.model,
        "--output",
        str(emissions),
        "--no-prepack",
        "--no-reuse",
        "--trim-heap",
    ],
)
run(
    "dtw",
    [
        "pnpm",
        "exec",
        "tsx",
        "scripts/audit-production-alignment.ts",
        "--audio",
        a.audio,
        "--transcript",
        a.transcript,
        "--output",
        str(out / "dtw"),
    ],
)
run(
    "decode",
    [
        sys.executable,
        "scripts/audit-ctc-robust.py",
        "--emissions",
        str(emissions),
        "--metadata",
        a.metadata,
        "--transcript",
        a.transcript,
        "--dtw",
        str(out / "dtw/report.json"),
        "--star-penalty",
        str(params["starPenalty"]),
        "--skip-penalty",
        str(params["skipPenalty"]),
        "--backend",
        "numba",
        "--output",
        str(out / "result.json"),
    ],
)
child_peak = max(
    json.loads(Path(str(emissions) + ".json").read_text())["peakRssMiB"],
    json.loads((out / "result.json").read_text())["peakRssMiB"],
)
report = {
    "seconds": time.perf_counter() - started,
    "peakProcessTreeRssMiB": peak / 1024,
    "conservativePeakMiB": max(peak / 1024, child_peak + rss_tree(os.getpid()) / 1024),
    "rssSamplingMs": 20,
    "stages": stages,
    "stagePeakProcessTreeRssMiB": stage_peaks,
    "jitCacheWasNew": cache_was_new,
    "includesDtw": True,
    "starPenalty": params["starPenalty"],
    "skipPenalty": params["skipPenalty"],
}
(out / "performance.json").write_text(json.dumps(report, indent=2))
print(json.dumps(report))
