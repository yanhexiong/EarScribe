"""Enumerate every local-OCR disagreement for visual review; never label OCR jitter automatically."""

import argparse
import hashlib
import json
import re
from pathlib import Path

p = argparse.ArgumentParser()
for name in ["plan", "frames", "output"]:
    p.add_argument("--" + name, required=True)
p.add_argument(
    "--reviews", help="Visually checked labels bound to the exact plan and OCR hashes"
)
args = p.parse_args()
plan = json.loads(Path(args.plan).read_text())
frames = json.loads(Path(args.frames).read_text())
assert len(frames) == plan["totalFrames"], (
    "Full baseline and keyframe plan must cover the same sampling count"
)
assert all(f["atMs"] == i * 250 for i, f in enumerate(frames)), (
    "Expected aligned 4 fps baseline"
)
assert all(0 <= k <= i for i, k in enumerate(plan["mapping"])), (
    "Invalid causal reuse plan"
)
text = lambda f: " ".join(x["text"] for x in f["lines"] if x["kept"])
norm = lambda f: re.sub(r"[^a-z0-9]", "", text(f).lower())
diffs = [
    i for i in range(len(frames)) if norm(frames[i]) != norm(frames[plan["mapping"][i]])
]
groups = []
for i in diffs:
    if not groups or i != groups[-1][-1] + 1:
        groups.append([])
    groups[-1].append(i)
rows = []
for g in groups:
    k = plan["mapping"][g[0]]
    rows.append(
        {
            "startMs": frames[g[0]]["atMs"],
            "endMs": frames[g[-1]]["atMs"] + 250,
            "keyMs": frames[k]["atMs"],
            "keyText": text(frames[k]),
            "frames": [{"atMs": frames[i]["atMs"], "text": text(frames[i])} for i in g],
            "review": None,
        }
    )
report = {
    "sampledFrames": len(frames),
    "selectedFrames": plan["keyframes"],
    "differingFrames": len(diffs),
    "candidateIntervals": len(groups),
    "maximumRawDisagreementMs": max([len(g) * 250 for g in groups], default=0),
    "confirmedMisses": None,
    "confirmedMaximumDelayMs": None,
    "note": "Candidate differences include OCR noise. Confirm misses only after visual inspection.",
    "candidates": rows,
}
report["planSha256"] = hashlib.sha256(
    json.dumps(
        {"mapping": plan["mapping"], "totalFrames": plan["totalFrames"]},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
).hexdigest()
report["framesSha256"] = hashlib.sha256(Path(args.frames).read_bytes()).hexdigest()
if args.reviews:
    labels = json.loads(Path(args.reviews).read_text())
    assert all(labels[k] == report[k] for k in ["planSha256", "framesSha256"]), (
        "Review belongs to different inputs"
    )
    assert len(labels["candidates"]) == len(rows)
    for row, reviewed in zip(rows, labels["candidates"]):
        assert all(reviewed[k] == row[k] for k in ["startMs", "endMs", "keyMs"])
        assert set(reviewed["inspectedTimesMs"]) >= {
            row["keyMs"],
            *[f["atMs"] for f in row["frames"]],
        }
        assert reviewed["review"] in ["same_visible_caption", "missed_caption_change"]
        row["review"] = reviewed["review"]
        row["inspectedTimesMs"] = reviewed["inspectedTimesMs"]
    misses = [r for r in rows if r["review"] == "missed_caption_change"]
    report["confirmedMisses"] = len(misses)
    report["confirmedMaximumDelayMs"] = max(
        (r["endMs"] - r["startMs"] for r in misses), default=0
    )
    report["note"] = (
        "All OCR-disagreement candidates visually inspected. Does not detect changes where the baseline OCR itself returns identical text."
    )
Path(args.output).write_text(json.dumps(report, indent=2))
print(json.dumps({k: v for k, v in report.items() if k != "candidates"}))
