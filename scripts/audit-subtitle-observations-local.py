"""Recognize every distinct observation in a frozen plan; never use cached OCR as timing evidence."""

import argparse, json, re, resource, subprocess, sys, time
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["frames", "crops", "supplements", "output"]:
    p.add_argument("--" + k, required=True)
a = p.parse_args()
frames = json.loads(Path(a.frames).read_text())
out = Path(a.output)
out.mkdir(parents=True, exist_ok=True)
origins = sorted({f.get("recognitionAtMs", f["atMs"]) for f in frames})
results = {}
started = time.perf_counter()
child = subprocess.Popen(
    [sys.executable, "scripts/subtitle-ocr.py"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=(out / "engine.log").open("w"),
    text=True,
)
try:
    for at in origins:
        path = Path(a.crops if at % 250 == 0 else a.supplements) / f"{at}.jpg"
        child.stdin.write(
            json.dumps({"id": str(at), "path": str(path), "refineEnglishCrop": False})
            + "\n"
        )
        child.stdin.flush()
        r = json.loads(child.stdout.readline())
        if "error" in r:
            raise RuntimeError(r["error"])
        lines = []
        for l in r["lines"]:
            language = (
                "zh"
                if re.search("[\u3400-\u9fff]", l["text"])
                else "en"
                if re.search("[a-zA-Z]", l["text"])
                else "other"
            )
            box = l.get("box")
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
                    "text": l["text"],
                    "confidence": l["confidence"],
                    "language": language,
                    "kept": language == "en",
                    **({"bounds": bounds} if bounds else {}),
                }
            )
        results[at] = lines
    frames = [
        {**f, "lines": results[f.get("recognitionAtMs", f["atMs"])]} for f in frames
    ]
    (out / "frames.json").write_text(json.dumps(frames))
    (out / "report.json").write_text(
        json.dumps(
            {"observations": len(origins), "seconds": time.perf_counter() - started}
        )
    )
finally:
    child.stdin.close()
    child.wait(timeout=30)
    (out / "memory.json").write_text(
        json.dumps(
            {
                "childPeakMiB": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
                / 1024
            }
        )
    )
