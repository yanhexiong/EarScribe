"""Round 14 audit: re-OCR saved frames whose caption row is lopsided and attach word extents.

The output feeds scripts/audit-subtitle-round12.ts to compare final sentences with and without
the centred-caption cleanup. No model API; local RapidOCR only.

usage: audit-caption-axis-words.py frames.json video.mp4 out.json workdir
"""
import json
import os
import subprocess
import sys

frames_path, video, out_path, work = sys.argv[1:5]
FF = os.environ.get("FFMPEG", "ffmpeg")
PY = os.environ.get("LISTENING_OCR_PYTHON", os.path.expanduser("~/.cache/listening/rapidocr/bin/python"))
OCR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "subtitle-ocr.py")
os.makedirs(work, exist_ok=True)
frames = json.load(open(frames_path))
caps = [
    l
    for f in frames
    for l in f["lines"]
    if l.get("kept") and l.get("language") == "en" and l.get("bounds")
]
hs = sorted(
    l["bounds"]["bottom"] - l["bounds"]["top"]
    for l in caps
    if len(l["text"]) >= 12 and (l.get("confidence") or 0) >= 0.8
)
h = hs[len(hs) // 2]
cs = sorted(
    (l["bounds"]["left"] + l["bounds"]["right"]) / 2
    for l in caps
    if len(l["text"]) >= 12 and (l.get("confidence") or 0) >= 0.9 and l["bounds"]["bottom"] - l["bounds"]["top"] >= 0.7 * h
)
c = cs[len(cs) // 2]
need = set()
for f in frames:
    rows = []
    for l in sorted(
        (l for l in f["lines"] if l.get("kept") and l.get("language") == "en" and l.get("bounds") and l["bounds"]["bottom"] - l["bounds"]["top"] >= 0.7 * h),
        key=lambda l: l["bounds"]["left"],
    ):
        b = l["bounds"]
        for r in rows:
            if any(min(x["bounds"]["bottom"], b["bottom"]) - max(x["bounds"]["top"], b["top"]) >= 0.5 * min(x["bounds"]["bottom"] - x["bounds"]["top"], b["bottom"] - b["top"]) for x in r):
                r.append(l)
                break
        else:
            rows.append([l])
    for r in rows:
        left = min(x["bounds"]["left"] for x in r)
        right = max(x["bounds"]["right"] for x in r)
        if right < c - h or left > c + h:
            continue
        if abs((c - left) - (right - c)) >= 2 * h:
            need.add(f.get("recognitionAtMs", f["atMs"]))
need = sorted(need)
print("centre", c, "height", h, "frames to re-OCR", len(need), flush=True)
requests = []
for at in need:
    path = f"{work}/{at}.png"
    if not os.path.exists(path):
        subprocess.run(
            [FF, "-loglevel", "error", "-y", "-ss", f"{at / 1000:.3f}", "-i", video, "-frames:v", "1",
             "-vf", "crop=iw*0.92:ih*0.0625:iw*0.04:ih*0.9375", path],
            check=True,
        )
    requests.append(json.dumps({"id": at, "path": path}))
proc = subprocess.run([PY, OCR], input="\n".join(requests) + "\n", capture_output=True, text=True)
results = {}
for row in proc.stdout.splitlines():
    try:
        d = json.loads(row)
    except ValueError:
        continue
    results[d["id"]] = d.get("lines", [])
attached = mismatched = 0
for f in frames:
    lines = results.get(f.get("recognitionAtMs", f["atMs"]))
    if lines is None:
        continue
    by_text = {" ".join(l["text"].split()): l for l in lines if l.get("words")}
    for l in f["lines"]:
        hit = by_text.get(" ".join(l["text"].split())) or by_text.get((l.get("rawText") or "").strip())
        if not hit and l.get("kept") and l.get("language") == "en":
            import difflib
            best = max(by_text.values(), key=lambda x: difflib.SequenceMatcher(None, x["text"].strip(), l["text"]).ratio(), default=None)
            if best and difflib.SequenceMatcher(None, best["text"].strip(), l["text"]).ratio() >= 0.9:
                hit = best
                l["text"] = best["text"].strip()
        if hit:
            l["wordSpans"] = [{"text": w[0], "left": w[1], "right": w[2]} for w in hit["words"]]
            attached += 1
        elif l.get("kept") and l.get("language") == "en":
            mismatched += 1
            print("  text mismatch", f["atMs"], repr(l["text"][:60]), "vs", [x["text"][:60] for x in lines], flush=True)
json.dump(frames, open(out_path, "w"))
print("attached", attached, "mismatched", mismatched)
