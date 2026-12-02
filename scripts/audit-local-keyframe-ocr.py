"""Real local keyframe OCR over saved production crops; causal reuse keeps every timestamp."""

import argparse, json, resource, time, subprocess, sys
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["plan", "frames", "crops", "output"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--no-refine", action="store_true")
a = p.parse_args()
plan = json.loads(Path(a.plan).read_text())
base = json.loads(Path(a.frames).read_text())
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
child = subprocess.Popen(
    [sys.executable, "scripts/subtitle-ocr.py"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=(out / "engine.log").open("w"),
    text=True,
)
results = {}
started = time.perf_counter()
durations = []
try:
    for i in plan["keyframeIndexes"]:
        begin = time.perf_counter()
        child.stdin.write(
            json.dumps(
                {
                    "id": str(i),
                    "path": str(Path(a.crops) / (str(i * 250) + ".jpg")),
                    "refineEnglishCrop": not a.no_refine,
                }
            )
            + "\n"
        )
        child.stdin.flush()
        r = json.loads(child.stdout.readline())
        if "error" in r:
            raise RuntimeError(r["error"])
        results[i] = r["lines"]
        durations.append(time.perf_counter() - begin)
        if len(results) % 100 == 0:
            print(
                json.dumps(
                    {"recognized": len(results), "total": len(plan["keyframeIndexes"])}
                ),
                flush=True,
            )
    frames = []
    for i, k in enumerate(plan["mapping"]):
        lines = []
        for line in results[k]:
            text = line["text"]
            import re

            language = (
                "zh"
                if re.search("[\u3400-\u9fff]", text)
                else "en"
                if re.search("[a-zA-Z]", text)
                else "other"
            )
            box = line.get("box")
            bounds = (
                {
                    "left": min(p[0] for p in box),
                    "right": max(p[0] for p in box),
                    "top": min(p[1] for p in box),
                    "bottom": max(p[1] for p in box),
                }
                if box
                else None
            )
            lines.append(
                {
                    "text": text,
                    "confidence": line["confidence"],
                    "language": language,
                    "kept": language == "en",
                    **({"bounds": bounds} if bounds else {}),
                }
            )
        frames.append({**base[i], "lines": lines, "recognitionAtMs": k * 250})
    (out / "frames.json").write_text(json.dumps(frames))
    (out / "report.json").write_text(
        json.dumps(
            {
                "selectedFrames": len(results),
                "totalFrames": len(frames),
                "wallSeconds": time.perf_counter() - started,
                "inferenceSeconds": sum(durations),
                "firstFrameSeconds": durations[0],
            },
            indent=2,
        )
    )
finally:
    child.stdin.close()
    child.wait(timeout=30)
    print(
        json.dumps(
            {
                "childPeakMiB": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
                / 1024
            }
        )
    )
