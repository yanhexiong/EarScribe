"""Bounded original-track VAD onset ablation; frozen vocal references only score results."""

import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--fixture", default="scripts/fixtures/round10-acceptance.json")
parser.add_argument(
    "--main-vad", default="/tmp/listening-acceptance-round3/vocals/vad.json"
)
parser.add_argument(
    "--holdout-vad", default="/tmp/listening-acceptance-round6/holdout-vocals/vad.json"
)
parser.add_argument("--output", required=True)
args = parser.parse_args()
f = json.loads(Path(args.fixture).read_text())
out = Path(args.output)
out.parent.mkdir(parents=True, exist_ok=True)
reports = {}
for name, path, run in [
    (
        "holdout",
        args.holdout_vad,
        "after-holdout",
    ),
    ("main", args.main_vad, "after-main"),
]:
    regions = json.loads(Path(path).read_text())["speech"]["original"]["regions"]
    r = f["frozenReferences"][name]
    d = f["adapterRuns"][run]["report"]
    rows = []
    for gate in [0.0005, 0.01, 0.05, 0.5, 1]:
        for pad in [0, 16, 32]:
            changes = []
            errors = []
            worse = []
            new = [x["startMs"] for x in d["playbackRanges"]]
            for i, (c, p) in enumerate(zip(d["confidenceRows"], d["playbackRanges"])):
                if c["confidence"] >= gate:
                    continue
                candidates = [
                    v["startMs"] - pad
                    for v in regions
                    if 0 < p["startMs"] - (v["startMs"] - pad) <= 250
                    and v["endMs"] >= d["ranges"][i]["startMs"] + 100
                ]
                if not candidates:
                    continue
                begin = max(candidates)
                if i and begin < d["playbackRanges"][i - 1]["endMs"]:
                    continue
                new[i] = begin
                changes.append({"sentence": i, "before": p["startMs"], "after": begin})
            for v in r["verification"]:
                if not v["headVerified"]:
                    continue
                i = v["sentence"]
                ref = r["referenceRanges"][i]["startMs"] - v["headVadErrorMs"]
                old = d["playbackRanges"][i]["startMs"] - ref
                error = new[i] - ref
                errors.append(error)
                if abs(error) > abs(old):
                    worse.append(
                        {"sentence": i, "beforeError": old, "afterError": error}
                    )
            rows.append(
                {
                    "gate": gate,
                    "padMs": pad,
                    "changes": changes,
                    "headCuts": sum(x > 30 for x in errors),
                    "worseVerified": worse,
                }
            )
    reports[name] = rows
out.write_text(json.dumps(reports, indent=2))
for name, rows in reports.items():
    print(
        name,
        [
            (
                r["gate"],
                r["padMs"],
                r["headCuts"],
                len(r["changes"]),
                len(r["worseVerified"]),
            )
            for r in rows
        ],
    )
