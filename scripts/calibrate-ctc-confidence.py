"""Select only on the calibration video; frozen threshold application never fits labels."""

import argparse
import json
from pathlib import Path


def evaluate(reference, candidate, threshold):
    rows = candidate["confidenceRows"]
    ranges = candidate["ranges"]
    refs = reference["referenceRanges"]
    flagged = {
        r["sentence"]
        for r in rows
        if r["mandatoryReview"]
        or ranges[r["sentence"]]["fallback"]
        or r["confidence"] < threshold
    }
    errors = []
    verified = set()
    for v in reference["verification"]:
        i = v["sentence"]
        if v["headVerified"] or v["tailVerified"]:
            verified.add(i)
        for side, key in [("head", "startMs"), ("tail", "endMs")]:
            if v[side + "Verified"]:
                error = ranges[i][key] - refs[i][key] + v[side + "VadErrorMs"]
                if abs(error) > 300:
                    errors.append({"sentence": i, "endpoint": side, "errorMs": error})
    wrong = {e["sentence"] for e in errors}
    recalled = sum(e["sentence"] in flagged for e in errors)
    auxiliary = [
        i
        for i, r in enumerate(refs)
        if not r["fallback"]
        and max(abs(ranges[i][k] - r[k]) for k in ["startMs", "endMs"]) > 300
    ]
    return {
        "threshold": threshold,
        "errorEndpoints": len(errors),
        "recalledErrorEndpoints": recalled,
        "recall": recalled / len(errors) if errors else None,
        "falsePositiveVerifiedSentences": len((flagged & verified) - wrong),
        "verifiedSentences": len(verified),
        "flaggedUnverifiedSentences": len(flagged - verified),
        "reviewSentenceCount": len(flagged),
        "sentenceCount": len(rows),
        "auxiliaryErrorSentences": len(auxiliary),
        "auxiliaryRecalledSentences": len(flagged & set(auxiliary)),
        "auxiliaryFalsePositiveSentences": len(flagged - set(auxiliary)),
        "errors": errors,
        "flaggedSentenceIds": sorted(flagged),
    }


def main():
    p = argparse.ArgumentParser()
    for k in ["reference", "candidates", "name", "output"]:
        p.add_argument("--" + k, required=True)
    p.add_argument("--threshold", type=float)
    a = p.parse_args()
    load = lambda f: json.loads(Path(f).read_text())
    reference = load(a.reference)
    candidate = load(a.candidates)["candidates"][a.name]
    if a.threshold is None:
        thresholds = [0] + [r["confidence"] + 1e-9 for r in candidate["confidenceRows"]]
        trials = [evaluate(reference, candidate, t) for t in thresholds]
        eligible = [r for r in trials if r["recall"] is not None and r["recall"] >= 0.9]
        if not eligible:
            result = evaluate(reference, candidate, 0.5)
            result["calibrationUnresolved"] = True
        else:
            result = min(
                eligible,
                key=lambda r: (
                    r["falsePositiveVerifiedSentences"],
                    r["reviewSentenceCount"],
                    r["threshold"],
                ),
            )
        result["thresholdFitOnThisDataset"] = True
    else:
        result = evaluate(reference, candidate, a.threshold)
        result["thresholdFitOnThisDataset"] = False
    flagged = set(result["flaggedSentenceIds"])
    result["sentences"] = [
        {
            **r,
            "needsListeningReview": r["sentence"] in flagged,
            "playbackStartMs": candidate["ranges"][r["sentence"]]["startMs"],
            "playbackEndMs": candidate["ranges"][r["sentence"]]["endMs"],
        }
        for r in candidate["confidenceRows"]
    ]
    Path(a.output).write_text(json.dumps(result, indent=2))
    print(
        json.dumps(
            {
                k: v
                for k, v in result.items()
                if k not in ["sentences", "errors", "flaggedSentenceIds"]
            }
        )
    )


if __name__ == "__main__":
    main()
