"""Compare timing methods using Silero pause onsets, with no fitted time shift."""

import argparse
import json
import math
from pathlib import Path


def distribution(values):
    if not values:
        return {"n": 0, "median": None, "p95": None, "medianAbs": None, "p95Abs": None}
    v = sorted(values)
    a = sorted(abs(x) for x in values)
    return {
        "n": len(v),
        "median": v[math.ceil(0.5 * len(v)) - 1],
        "p95": v[math.ceil(0.95 * len(v)) - 1],
        "medianAbs": a[math.ceil(0.5 * len(a)) - 1],
        "p95Abs": a[math.ceil(0.95 * len(a)) - 1],
    }


p = argparse.ArgumentParser()
for n in ["transcript", "whisper", "mms", "vad", "output"]:
    p.add_argument("--" + n, required=True)
p.add_argument("--track", default="vocals", choices=["original", "vocals"])
args = p.parse_args()
load = lambda p: json.loads(Path(p).read_text())
sentences = load(args.transcript)["sentences"]
a = load(args.whisper)
b = load(args.mms)
regions = load(args.vad)["speech"][args.track]["regions"]
bw = {(w["sentence"], w["wordIndex"]): w for w in b["words"]}
words = []
heads = []
for w in a["words"]:
    m = bw.get((w["sentence"], w["wordIndex"]))
    if not m or w["startMs"] is None or m["startMs"] is None:
        continue
    row = {
        "sentence": w["sentence"],
        "wordIndex": w["wordIndex"],
        "word": w["word"],
        "startDifferenceMs": m["startMs"] - w["startMs"],
        "endDifferenceMs": m["endMs"] - w["endMs"],
        "whisperStartMs": w["startMs"],
        "mmsStartMs": m["startMs"],
    }
    words.append(row)
    if w["wordIndex"] != 0:
        continue
    # Use the speech region containing BOTH first-word ends. Subtitle-derived
    # sentence starts can be interpolated nearly a second early; nearest subtitle
    # onset alone can select the previous sentence's pause.
    candidates = [
        (i, r)
        for i, r in enumerate(regions)
        if r["startMs"] - 50 <= w["endMs"] - 20 <= r["endMs"] + 50
        and r["startMs"] - 50 <= m["endMs"] - 20 <= r["endMs"] + 50
        and r["startMs"] - (regions[i - 1]["endMs"] if i else 0) >= 100
        and min(w["startMs"], m["startMs"]) - 150
        <= r["startMs"]
        <= max(w["startMs"], m["startMs"]) + 150
    ]
    onset = candidates[0][1]["startMs"] if len(candidates) == 1 else None
    heads.append(
        {
            **row,
            "pause": onset is not None,
            "vadStartMs": onset,
            "multipleNearbyOnsets": len(candidates) > 1,
            "whisperVadErrorMs": None if onset is None else w["startMs"] - onset,
            "mmsVadErrorMs": None if onset is None else m["startMs"] - onset,
        }
    )
chunk_starts = {
    si: round(c["start"] * 1000) for c in a["chunks"] for si in c["sentenceIndexes"]
}
anchored = [
    w
    for w in a["words"]
    if w["startMs"] is not None and abs(w["startMs"] - chunk_starts[w["sentence"]]) <= 1
]
report = {
    "totalWords": len(a["words"]),
    "comparableWords": len(words),
    "startAgreement80Ms": sum(abs(r["startDifferenceMs"]) <= 80 for r in words),
    "bothEndsAgreement80Ms": sum(
        max(abs(r["startDifferenceMs"]), abs(r["endDifferenceMs"])) <= 80 for r in words
    ),
    "sentenceHeadStartAgreement80Ms": sum(
        abs(r["startDifferenceMs"]) <= 80 for r in heads
    ),
    "comparableHeads": len(heads),
    "missingWhisperWords": sum(w["startMs"] is None for w in a["words"]),
    "missingMmsWords": sum(w["startMs"] is None for w in b["words"]),
    "anchoredWhisperTargetCount": len(anchored),
    "noTimeShiftApplied": True,
    "vadModel": "silero-vad",
    "track": args.track,
    "onsetSelection": "speech region containing both first-word ends, onset within model-start envelope +/-150ms, preceded by >=100ms silence; conditional diagnostic, not manual truth",
    "allWordStartDifference": distribution([r["startDifferenceMs"] for r in words]),
    "sentenceHeads": {},
}
for label, subset in [
    ("after_pause", [r for r in heads if r["pause"]]),
    ("continuous", [r for r in heads if not r["pause"]]),
]:
    report["sentenceHeads"][label] = {
        "difference": distribution([r["startDifferenceMs"] for r in subset]),
        "whisperVsVad": distribution(
            [r["whisperVadErrorMs"] for r in subset if r["pause"]]
        ),
        "mmsVsVad": distribution([r["mmsVadErrorMs"] for r in subset if r["pause"]]),
    }
report["anchoredWhisperWords"] = anchored
report["heads"] = heads
report["words"] = words
Path(args.output).write_text(json.dumps(report, indent=2))
print(
    json.dumps(
        {
            k: v
            for k, v in report.items()
            if k not in ["words", "heads", "anchoredWhisperWords"]
        }
    )
)
