"""Freeze MMS/VAD endpoint selection before any candidate parameter search."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "audit", Path(__file__).with_name("audit-mms-vad-reference.py")
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
p = argparse.ArgumentParser()
for k in ["transcript", "mms", "vad", "output"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--dtw")
a = p.parse_args()
load = lambda f: json.loads(Path(f).read_text())
doc, mms, vad = map(load, [a.transcript, a.mms, a.vad])
dtw = load(a.dtw) if a.dtw else None
refs = audit.ranges_from_mms(doc, mms)
regions = vad["speech"]["vocals"]["regions"]
verification = []
for i, r in enumerate(refs):
    if r["fallback"]:
        continue
    on = min(regions, key=lambda v: abs(v["startMs"] - r["startMs"]))
    off = min(regions, key=lambda v: abs(v["endMs"] - r["endMs"]))
    h = r["startMs"] - on["startMs"]
    t = r["endMs"] - off["endMs"]
    verification.append(
        {
            "sentence": i,
            "headVerified": abs(h) <= 80,
            "tailVerified": abs(t) <= 80,
            "headVadErrorMs": h,
            "tailVadErrorMs": t,
        }
    )
result = {
    "sentenceCount": len(refs),
    "referenceRanges": refs,
    "verification": verification,
    "mmsLocatable": sum(not r["fallback"] for r in refs),
    "vadVerifiedHeads": sum(v["headVerified"] for v in verification),
    "vadVerifiedTails": sum(v["tailVerified"] for v in verification),
    "scores": {"dtw-original": {"ranges": dtw["ranges"]}} if dtw else {},
    "provenance": {
        k: hashlib.sha256(Path(getattr(a, k)).read_bytes()).hexdigest()
        for k in ["transcript", "mms", "vad", "dtw"]
        if getattr(a, k)
    },
}
with Path(a.output).open("x") as f:
    json.dump(result, f, indent=2)
print(
    json.dumps(
        {
            k: v
            for k, v in result.items()
            if k not in ["referenceRanges", "verification", "scores"]
        }
    )
)
