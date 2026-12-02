"""Run a fresh local worker with a process-tree RSS sampler. Never reads user configuration."""

import argparse, json, os, subprocess, time
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["root", "output", "entry", "video", "audio"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--resume-task")
p.add_argument("--legacy-replay", action="store_true")
a = p.parse_args()
root = Path(a.root)
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
env = os.environ.copy()
for k in list(env):
    if k.startswith(("LISTENING_", "HF_")) or k in ("VIRTUAL_ENV", "PYTHONPATH"):
        env.pop(k)
env.update(
    XDG_CACHE_HOME=str(root / "cache"),
    UV_CACHE_DIR=str(root / "uv"),
    UV_PYTHON_INSTALL_DIR=str(root / "python"),
    PYTHONNOUSERSITE="1",
    LISTENING_DATA_DIR=str(root / "data"),
    LISTENING_OCR_DEVICE="cpu",
)
# The production launcher applies these V8/allocator limits; measure the worker the way it ships.
env = json.loads(
    subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "const { workerEnvironment } = await import(process.argv[1]);"
            "process.stdout.write(JSON.stringify(workerEnvironment(JSON.parse(process.argv[2]))));",
            (Path(__file__).resolve().parent / "worker-environment.mjs").as_uri(),
            json.dumps(env),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
)


def process_memory(pid):
    try:
        own = next(
            int(l.split()[1])
            for l in Path(f"/proc/{pid}/status").read_text().splitlines()
            if l.startswith("VmRSS:")
        )
        rows = [
            {
                "pid": pid,
                "name": Path(f"/proc/{pid}/comm").read_text().strip(),
                "rssMiB": own / 1024,
            }
        ]
        for child in Path(f"/proc/{pid}/task/{pid}/children").read_text().split():
            rows.extend(process_memory(int(child)))
        return rows
    except (OSError, StopIteration):
        return []


start = time.perf_counter()
peak = 0
samples = []
peak_processes = []
with (out / "worker.log").open("w") as log:
    proc = subprocess.Popen(
        [
            "node",
            a.entry,
            "--video",
            a.video,
            "--audio",
            a.audio,
            "--data-dir",
            str(root / "data"),
            "--output",
            str(out),
        ]
        + (["--resume-task", a.resume_task] if a.resume_task else [])
        + (["--legacy-replay", "true"] if a.legacy_replay else []),
        env=env,
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    last = 0
    while proc.poll() is None:
        now = time.perf_counter() - start
        processes = process_memory(proc.pid)
        m = sum(row["rssMiB"] for row in processes)
        if m > peak:
            peak = m
            peak_processes = processes
        if now - last >= 0.2:
            samples.append([round(now, 3), round(m, 2)])
            last = now
        time.sleep(0.02)
(out / "performance.json").write_text(
    json.dumps(
        {
            "seconds": time.perf_counter() - start,
            "peakMiB": peak,
            "exitCode": proc.returncode,
            "samples": samples,
            "peakProcesses": peak_processes,
        },
        indent=2,
    )
)
raise SystemExit(proc.returncode)
