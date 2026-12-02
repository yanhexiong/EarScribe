"""Trace every original sentence's fallback; pollution flags are evidence, not causal proof."""

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

p = argparse.ArgumentParser()
for k in ["transcript", "alignment", "production-report", "mms", "cleaned", "output"]:
    p.add_argument("--" + k, required=True)
a = p.parse_args()
load = lambda f: json.loads(Path(f).read_text())
doc = load(a.transcript)
alignment = load(a.alignment)
production = load(a.production_report)
mms = load(a.mms)
cleaned = load(a.cleaned)
norm = lambda s: re.sub("[^a-z0-9]", "", s.lower())
removed = cleaned["cleanup"]["removed"]
repairs = cleaned["cleanup"]["repairs"]
capacity = {
    i
    for c in mms["chunks"]
    if c["error"] and "CTC" in c["error"]
    for i in c["sentenceIndexes"]
}
mwords = {(w["sentence"], w["wordIndex"]): w for w in mms["words"]}
rows = []
for i, s in enumerate(doc["sentences"]):
    w = re.findall("[a-z0-9]+", s["text"].lower())
    grams = [" ".join(w[j : j + 5]) for j in range(len(w) - 4)]
    flags = []
    needle = norm(s["text"])
    if len(grams) != len(set(grams)):
        flags.append("repeated_subtitle")
    if any(
        len(norm(l["text"])) >= 12
        and norm(l["text"]) in needle
        and s["startMs"] - 3000 <= l["atMs"] <= s["endMs"] + 3000
        for l in removed
    ) or re.search(r"https?://|www\.|github\.io|•", s["text"], re.IGNORECASE):
        flags.append("background_text")
    if any(
        len(norm(l["original"])) >= 12
        and norm(l["original"]) in needle
        and s["startMs"] - 3000 <= l["atMs"] <= s["endMs"] + 3000
        for l in repairs
    ):
        flags.append("transient_ocr_corruption")
    candidate = alignment["segments"][i]
    words = [
        r
        for r in alignment["words"]
        if r["sourceStartOffset"] >= candidate["sourceStartOffset"]
        and r["sourceEndOffset"] <= candidate["sourceEndOffset"]
    ]
    complete = bool(words) and all(
        r["status"] != "unmatched"
        and r["timeStartMs"] is not None
        and r["timeEndMs"] is not None
        and r["timeEndMs"] > r["timeStartMs"]
        for r in [words[0], words[-1]]
    )
    r = production["ranges"][i]
    reason = "accepted"
    if r["fallback"]:
        if not complete:
            reason = "dtw_missing_boundary"
        elif candidate["timeStartMs"] is None or candidate["timeEndMs"] is None:
            reason = "dtw_failure"
        elif (
            max(
                abs(candidate["timeStartMs"] - s["startMs"]),
                abs(candidate["timeEndMs"] - s["endMs"]),
            )
            > 1500
        ):
            reason = "over_1500ms"
        else:
            reason = "other_invalid_range"
    sentence_words = [r for r in mms["words"] if r["sentence"] == i]
    mf, ml = sentence_words[0], sentence_words[-1]
    mreason = (
        "ctc_capacity_failure"
        if i in capacity
        else "missing_mms_boundary"
        if mf["startMs"] is None or ml["endMs"] is None or ml["endMs"] <= mf["startMs"]
        else "locatable"
    )
    rows.append(
        {
            "sentence": i,
            "startMs": s["startMs"],
            "endMs": s["endMs"],
            "text": s["text"],
            "textSha256": hashlib.sha256(s["text"].encode()).hexdigest(),
            "transcriptFlags": flags,
            "wordsPerSecond": round(
                len(w) / max(0.1, (s["endMs"] - s["startMs"]) / 1000), 2
            ),
            "dtwFallback": r["fallback"],
            "dtwReason": reason,
            "mmsReason": mreason,
            "primaryDtwReason": "transcript_contamination_associated"
            if r["fallback"] and flags
            else reason,
        }
    )
report = {
    "sentences": len(rows),
    "dtwReasons": dict(Counter(r["dtwReason"] for r in rows)),
    "mmsReasons": dict(Counter(r["mmsReason"] for r in rows)),
    "primaryDtwReasons": dict(Counter(r["primaryDtwReason"] for r in rows)),
    "pollutionFlags": dict(Counter(f for r in rows for f in r["transcriptFlags"])),
    "note": "Pollution association is inferred from repeated phrases and geometry/temporal cleanup; counts overlap. DTW rejection and MMS capacity reasons are kept separate.",
    "rows": rows,
}
Path(a.output).write_text(json.dumps(report, indent=2))
print(json.dumps({k: v for k, v in report.items() if k != "rows"}))
