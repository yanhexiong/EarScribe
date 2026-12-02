"""Re-score common sentences with the unchanged round10 frozen reference and round11 comparison."""

import argparse, contextlib, io, json, runpy, sys
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("--root", required=True)
a = p.parse_args()
root = Path(a.root)
old = json.loads(Path("scripts/fixtures/round10-acceptance.json").read_text())
previous = json.loads(Path("scripts/fixtures/round11-acceptance.json").read_text())
out = {}
for name in ["main", "holdout"]:
    ref = old["frozenReferences"][name]
    (root / f"{name}-frozen.json").write_text(json.dumps(ref))
    transcript = {
        "sentences": old["transcripts"]["mainAfter" if name == "main" else "holdout"]
    }
    (root / f"{name}-old.json").write_text(json.dumps(transcript))
    before = old["adapterRuns"]["after-" + name]["report"]
    (root / f"{name}-old-report.json").write_text(json.dumps(before))
    sys.argv = [
        "score-ctc-production",
        "--old-reference",
        str(root / f"{name}-frozen.json"),
        "--old-transcript",
        str(root / f"{name}-old.json"),
        "--new-transcript",
        str(root / f"{name}-ready.json"),
        "--before",
        str(root / f"{name}-old-report.json"),
        "--after",
        str(root / f"{name}-ready-ctc/report.json"),
        "--output",
        str(root / f"{name}-frozen-score.json"),
    ]
    with contextlib.redirect_stdout(io.StringIO()):
        module = runpy.run_path("scripts/score-ctc-production.py")
    current = module["result"]
    mapping = {int(i): j for i, j in current["mapping"].items()}
    last = previous["paired"][name]
    mapping11 = {int(i): j for i, j in last["mapping"].items()}
    common = sorted(set(mapping) & set(mapping11))
    report = json.loads((root / f"{name}-ready-ctc/report.json").read_text())
    prior = previous["adapterRuns"]["recovered-after-" + name]["report"]
    out[name] = {
        "mapping": mapping,
        "commonSentences": len(common),
        "before": module["evaluate"](ref, prior, {i: mapping11[i] for i in common}),
        "after": module["evaluate"](ref, report, {i: mapping[i] for i in common}),
        "totalSentences": len(report["ranges"]),
        "totalFlags": sum(c["needsListeningReview"] for c in report["confidenceRows"]),
    }
    targets = [108, 111] if name == "main" else [104, 116, 202, 234]
    cuts = []
    for old_index in targets:
        j = mapping.get(old_index)
        if j is None:
            cuts.append({"oldSentence": old_index, "unchanged": False})
            continue
        v = next(v for v in ref["verification"] if v["sentence"] == old_index)
        start = ref["referenceRanges"][old_index]["startMs"] - v["headVadErrorMs"]
        r = report["ranges"][j]
        c = report["confidenceRows"][j]
        cuts.append(
            {
                "oldSentence": old_index,
                "sentence": j,
                "referenceStartMs": start,
                "ctcStartMs": r["startMs"],
                "playbackStartMs": report["playbackRanges"][j]["startMs"],
                "confidence": c["confidence"],
                "flagged": c["needsListeningReview"],
                "evidence": c["evidence"],
            }
        )
    out[name]["sixCuts"] = cuts
(root / "paired.json").write_text(json.dumps(out, indent=2))
print(
    json.dumps(
        {
            k: {
                x: v[x]
                for x in ["commonSentences", "totalSentences", "totalFlags", "sixCuts"]
            }
            for k, v in out.items()
        },
        indent=2,
    )
)
