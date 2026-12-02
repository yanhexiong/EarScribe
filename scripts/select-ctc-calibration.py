"""Select the predeclared calibration grid without consulting the main video."""

import argparse
import hashlib
import json
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["scores", "candidates", "reference", "plan", "output"]:
    p.add_argument("--" + k, required=True)
a = p.parse_args()
load = lambda f: json.loads(Path(f).read_text())
scores = load(a.scores)["scores"]
candidates = load(a.candidates)["candidates"]
rows = []
for name, s in scores.items():
    if not name.startswith("holdout-star"):
        continue
    v = s["primaryVad"]
    c = candidates[name]
    rows.append(
        {
            "name": name,
            "starPenalty": c["starPenalty"],
            "skipPenalty": c["skipPenalty"],
            "headCuts": v["headCuts"],
            "tailCuts": v["tailCuts"],
            "worstEndpointP95Ms": max(v["heads"]["p95AbsMs"], v["tails"]["p95AbsMs"]),
            "fallbacks": s["fallbacks"],
            "skippedWords": c["skippedWords"],
        }
    )
assert len(rows) == 9
selected = min(
    rows,
    key=lambda r: (
        r["headCuts"] + r["tailCuts"],
        r["worstEndpointP95Ms"],
        r["fallbacks"],
        r["name"],
    ),
)
result = {
    "selected": selected,
    "grid": rows,
    "calibrationVideo": "BV1M5miBiEQd",
    "untunedVideo": "BV1ceYR65ERT",
    "referenceSha256": hashlib.sha256(Path(a.reference).read_bytes()).hexdigest(),
    "predeclaredPlan": load(a.plan),
    "mainVideoUsedForSelection": False,
}
with Path(a.output).open("x") as f:
    json.dump(result, f, indent=2)
print(json.dumps(result["selected"]))
