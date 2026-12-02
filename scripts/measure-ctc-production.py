"""Measure process-tree RSS of the production Node+Python adapter, excluding DTW separately."""

import argparse
import json
import os
import subprocess
import time
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["audio", "transcript", "output", "cache", "python"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--entry")
a = p.parse_args()
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
phase = out / "phase"
phase.write_text("ctc")


def rss(pid):
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        own = next(
            int(l.split()[1]) for l in status.splitlines() if l.startswith("VmRSS:")
        )
        return own + sum(
            rss(int(c))
            for c in Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
        )
    except (OSError, StopIteration):
        return 0


peaks = {"ctc": 0, "dtw": 0}
supervised_peaks = {"ctc": 0, "dtw": 0}
tick = time.perf_counter()
with (out / "run.log").open("w") as log:
    proc = subprocess.Popen(
        (
            ["node", a.entry]
            if a.entry
            else ["pnpm", "exec", "tsx", "scripts/audit-english-ctc-production.ts"]
        )
        + [a.audio, a.transcript, a.output, a.cache, a.python, str(phase)],
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    while proc.poll() is None:
        key = phase.read_text().strip() or "ctc"
        peaks[key] = max(peaks[key], rss(proc.pid) / 1024)
        supervised_peaks[key] = max(supervised_peaks[key], rss(os.getpid()) / 1024)
        time.sleep(0.02)
    if proc.returncode:
        raise RuntimeError("Production audit failed; see run.log")
report = {
    "wallSeconds": time.perf_counter() - tick,
    "processTreePeakMiB": peaks,
    "includingMeasurementSupervisorMiB": supervised_peaks,
    "samplingMs": 20,
}
(out / "performance.json").write_text(json.dumps(report, indent=2))
print(json.dumps(report))
