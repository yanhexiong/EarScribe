"""Offline confidence ablation on frozen references; no API calls or model inference."""

import argparse
import json
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("--report", required=True)
p.add_argument("--reference", required=True)
p.add_argument("--output", required=True)
a = p.parse_args()
d = json.loads(Path(a.report).read_text())
r = json.loads(Path(a.reference).read_text())
errors = []
verified = set()
for v in r["verification"]:
    i = v["sentence"]
    for side, k in [("head", "startMs"), ("tail", "endMs")]:
        if v[side + "Verified"]:
            verified.add(i)
            err = (
                d["playbackRanges"][i][k]
                - r["referenceRanges"][i][k]
                + v[side + "VadErrorMs"]
            )
            if abs(err) > 300:
                errors.append({"sentence": i, "side": side, "errorMs": err})
wrong = {e["sentence"] for e in errors}
rows = []
for threshold in [0, 1e-6, 1e-5, 1e-4, 0.00032, 0.0005, 0.001, 0.003, 0.01, 0.1]:
    for mode in ["posterior", "dtw", "both", "cross_check_missing"]:
        flags = set()
        for c in d["confidenceRows"]:
            posterior = c["confidence"] < threshold
            delta = next(
                (
                    float(e.split(":")[1])
                    for e in c["evidence"]
                    if e.startswith("dtw_disagreement_ms:")
                ),
                None,
            )
            dtw = delta is None or delta > 500
            flag = {
                "posterior": posterior,
                "dtw": dtw,
                "both": posterior or dtw,
                "cross_check_missing": True,
            }[mode]
            if flag:
                flags.add(c["sentence"])
        recalled = sum(e["sentence"] in flags for e in errors)
        rows.append(
            {
                "mode": mode,
                "threshold": threshold,
                "flagged": len(flags),
                "fraction": len(flags) / len(d["confidenceRows"]),
                "recalled": recalled,
                "errors": len(errors),
                "recall": recalled / len(errors) if errors else None,
                "falsePositiveVerified": len((flags & verified) - wrong),
                "unverified": len(flags - verified),
            }
        )
Path(a.output).write_text(json.dumps({"errors": errors, "rows": rows}, indent=2))
