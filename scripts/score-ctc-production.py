"""Report full new references and unchanged sentences against the frozen old reference."""

import argparse
import importlib.util
import json
from pathlib import Path

p = argparse.ArgumentParser()
for k in [
    "old-reference",
    "old-transcript",
    "new-transcript",
    "before",
    "after",
    "output",
]:
    p.add_argument("--" + k, required=True)
p.add_argument(
    "--new-reference",
    help="Omit for strictly frozen paired scoring; changed sentences are not rescored as new truth.",
)
a = p.parse_args()
load = lambda p: json.loads(Path(p).read_text())
spec = importlib.util.spec_from_file_location(
    "score", Path(__file__).with_name("audit-mms-vad-reference.py")
)
score = importlib.util.module_from_spec(spec)
spec.loader.exec_module(score)
oldref = load(a.old_reference)
newref = load(a.new_reference) if a.new_reference else None
old, new = load(a.old_transcript)["sentences"], load(a.new_transcript)["sentences"]
before, after = load(a.before), load(a.after)
mapping = {}
for i, s in enumerate(old):
    matches = [
        j
        for j, t in enumerate(new)
        if s["text"] == t["text"]
        and s["startMs"] <= t["endMs"]
        and t["startMs"] <= s["endMs"]
    ]
    if len(matches) == 1:
        mapping[i] = matches[0]
# Do not select whichever duplicate occurrence has a favorable acoustic time.
counts = {j: list(mapping.values()).count(j) for j in mapping.values()}
mapping = {i: j for i, j in mapping.items() if counts[j] == 1}


def evaluate(ref, candidate, pairs):
    heads = []
    tails = []
    errors = []
    verified = set()
    flagged = {
        i
        for i, j in pairs.items()
        if candidate["confidenceRows"][j]["needsListeningReview"]
    }
    refs = ref["referenceRanges"]
    rs = candidate["playbackRanges"]
    for v in ref["verification"]:
        i = v["sentence"]
        if i not in pairs:
            continue
        j = pairs[i]
        for side, k, values in [("head", "startMs", heads), ("tail", "endMs", tails)]:
            if v[side + "Verified"]:
                verified.add(i)
                error = rs[j][k] - refs[i][k] + v[side + "VadErrorMs"]
                values.append(error)
                if abs(error) > 300:
                    errors.append(
                        {
                            "sentence": i,
                            "candidateSentence": j,
                            "side": side,
                            "errorMs": error,
                        }
                    )
    mapped = [
        dict(refs[i], **rs[pairs[i]]) if i in pairs else refs[i]
        for i in range(len(refs))
    ]
    aux = score.score(mapped, refs, list(pairs))
    aux.pop("rows", None)
    wrong = {e["sentence"] for e in errors}
    recalled = sum(e["sentence"] in flagged for e in errors)
    return {
        "primary": {
            "heads": score.distribution(heads),
            "tails": score.distribution(tails),
            "headCuts": sum(v > 30 for v in heads),
            "tailCuts": sum(v < -30 for v in tails),
            "medianAbsMs": score.quantile([abs(v) for v in heads + tails], 0.5),
            "p95AbsMs": score.quantile([abs(v) for v in heads + tails], 0.95),
        },
        "auxiliary": aux,
        "flags": {
            "errors": errors,
            "recall": recalled / len(errors) if errors else None,
            "recalled": recalled,
            "falsePositiveVerifiedSentences": len((flagged & verified) - wrong),
            "flaggedUnverified": len(flagged - verified),
            "flagged": len(flagged),
        },
        "fallbacks": sum(rs[j]["fallback"] for j in pairs.values()),
        "sentences": len(pairs),
    }


result = {
    "oldSentenceCount": len(old),
    "newSentenceCount": len(new),
    "unchangedSentenceCount": len(mapping),
    "mapping": mapping,
    "beforeAllFrozen": evaluate(oldref, before, {i: i for i in range(len(old))}),
    "beforeUnchangedFrozen": evaluate(oldref, before, {i: i for i in mapping}),
    "afterUnchangedFrozen": evaluate(oldref, after, mapping),
    "afterAllNewReference": evaluate(newref, after, {i: i for i in range(len(new))})
    if newref
    else None,
    "warning": "Unchanged comparison retains the frozen reference. Changed sentences have no new reference unless explicitly supplied.",
}
Path(a.output).write_text(json.dumps(result, indent=2))
print(json.dumps({k: v for k, v in result.items() if k not in ["mapping"]}))
