"""Fixed round-four MMS/VAD references; VAD-verified endpoints are primary."""

import argparse
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "reference", Path(__file__).with_name("audit-mms-vad-reference.py")
)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
p = argparse.ArgumentParser()
for key in ["reference", "candidates", "output"]:
    p.add_argument("--" + key, required=True)
a = p.parse_args()
reference = json.loads(Path(a.reference).read_text())
candidates = json.loads(Path(a.candidates).read_text())["candidates"]
refs = reference["referenceRanges"]
result = {
    "reference": "Frozen vocal MMS with VAD cross-check, selected by MMS agreement, not human truth.",
    "verifiedHeads": sum(v["headVerified"] for v in reference["verification"]),
    "verifiedTails": sum(v["tailVerified"] for v in reference["verification"]),
    "scores": {},
}
for name, candidate in candidates.items():
    ranges = candidate["ranges"]
    heads, tails = [], []
    for v in reference["verification"]:
        i = v["sentence"]
        if v["headVerified"]:
            heads.append(
                ranges[i]["startMs"] - refs[i]["startMs"] + v["headVadErrorMs"]
            )
        if v["tailVerified"]:
            tails.append(ranges[i]["endMs"] - refs[i]["endMs"] + v["tailVadErrorMs"])
    primary = {
        "heads": audit.distribution(heads),
        "tails": audit.distribution(tails),
        "headCuts": sum(v > 30 for v in heads),
        "tailCuts": sum(v < -30 for v in tails),
        "pooledMedianAbsMs": audit.quantile([abs(v) for v in heads + tails], 0.5),
        "pooledP95AbsMs": audit.quantile([abs(v) for v in heads + tails], 0.95),
    }
    auxiliary = audit.score(
        ranges, refs, [i for i, ref in enumerate(refs) if not ref["fallback"]]
    )
    result["scores"][name] = {
        "primaryVad": primary,
        "auxiliaryMms": auxiliary,
        "fallbacks": sum(r["fallback"] for r in ranges),
        "invalidAcousticOverlaps": sum(
            r.get("invalidAcousticOverlap", False) for r in ranges
        ),
        "maxAdjacentPlaybackOverlapMs": max(
            [0]
            + [
                ranges[i]["endMs"] - ranges[i + 1]["startMs"]
                for i in range(len(ranges) - 1)
            ]
        ),
        "performance": {
            k: v
            for k, v in candidate.items()
            if k not in ["ranges", "editorRanges", "words"]
        },
    }
Path(a.output).write_text(json.dumps(result, indent=2))
for name, s in result["scores"].items():
    print(name, json.dumps({"vad": s["primaryVad"], "fallbacks": s["fallbacks"]}))
