"""Decode cached real emissions; no access to reference labels or tuning metrics."""

import argparse
import json
import math
import resource
import time
from pathlib import Path

import numpy as np
from alignment_normalization import spoken, tokens
from ctc_checkpoint import align_checkpoint

p = argparse.ArgumentParser()
for k in ["emissions", "metadata", "transcript", "dtw", "output"]:
    p.add_argument("--" + k, required=True)
p.add_argument("--star-penalty", type=float)
p.add_argument("--skip-penalty", type=float)
p.add_argument("--checkpoint-frames", type=int, default=256)
p.add_argument("--backend", choices=["numpy", "numba"], default="numpy")
a = p.parse_args()
started = time.perf_counter()
load = lambda f: json.loads(Path(f).read_text())
emissions = np.load(a.emissions)
doc = load(a.transcript)
dtw = load(a.dtw)["ranges"]
vocab = {c: i for i, c in enumerate(load(a.metadata)["labels"])}
ids = []
owners = []
word_ends = []
sentence_ends = []
source = []
for si, sentence in enumerate(doc["sentences"]):
    for wi, word in enumerate(tokens(sentence["text"])):
        parent = len(source)
        source.append({"sentence": si, "wordIndex": wi, "word": word})
        for norm in spoken(word):
            if ids:
                ids.append(vocab["|"])
                owners.append(None)
            for ch in norm.upper():
                ids.append(vocab[ch])
                owners.append(parent)
        word_ends.append(len(ids) - 1)
    sentence_ends.append(len(source) - 1)
result = align_checkpoint(
    emissions,
    ids,
    word_ends,
    sentence_ends,
    star_penalty=a.star_penalty,
    skip_penalty=a.skip_penalty,
    checkpoint_frames=a.checkpoint_frames,
    backend=a.backend,
)
logp = emissions - emissions.max(axis=1, keepdims=True)
logp -= np.log(np.exp(logp).sum(axis=1, keepdims=True))
word_tokens = [[] for _ in source]
for i, owner in enumerate(owners):
    if owner is not None:
        word_tokens[owner].append(i)
words = []
for wi, word in enumerate(source):
    indexes = word_tokens[wi]
    spans = [result["spans"][i] for i in indexes]
    skipped = all(s is None for s in spans)
    if not skipped and any(s is None for s in spans):
        raise AssertionError("Partial word skip is not legal")
    values = (
        []
        if skipped
        else [
            float(logp[start:end, ids[i]].mean())
            for i, (start, end) in zip(indexes, spans, strict=True)
        ]
    )
    words.append(
        {
            **word,
            "startMs": None if skipped else spans[0][0] * 20,
            "endMs": None if skipped else min(doc["durationMs"], spans[-1][1] * 20),
            "posterior": 0 if skipped else math.exp(sum(values) / len(values)),
            "skipped": skipped,
        }
    )
ranges = []
confidence = []
word_base = 0
star_frames = np.asarray(result["starFrames"], dtype=np.int32)
for si, sentence in enumerate(doc["sentences"]):
    ws = [w for w in words if w["sentence"] == si]
    valid = [w for w in ws if not w["skipped"]]
    fallback = not valid or ws[0]["skipped"] or ws[-1]["skipped"]
    start = valid[0]["startMs"] if valid else sentence["startMs"]
    end = valid[-1]["endMs"] if valid else sentence["endMs"]
    if start >= end:
        start = sentence["startMs"]
        end = sentence["endMs"]
        fallback = True
    ranges.append({"startMs": start, "endMs": end, "fallback": bool(fallback)})
    state_lo = 0 if word_base == 0 else 2 * (word_ends[word_base - 1] + 1)
    state_hi = 2 * (word_ends[word_base + len(ws) - 1] + 1)
    owned = (result["path"] >= state_lo) & (result["path"] <= state_hi)
    stars = int(owned[star_frames].sum()) if len(star_frames) else 0
    letters = int((owned & (result["path"] % 2 == 1)).sum())
    fraction = stars / max(1, stars + letters)
    boundary = min(ws[0]["posterior"], ws[-1]["posterior"])
    disagreement = max(abs(start - dtw[si]["startMs"]), abs(end - dtw[si]["endMs"]))
    score = min(boundary, math.exp(-2 * fraction), math.exp(-disagreement / 1500))
    skipped = [w["wordIndex"] for w in ws if w["skipped"]]
    confidence.append(
        {
            "sentence": si,
            "confidence": score,
            "boundaryPosterior": boundary,
            "starFraction": fraction,
            "dtwDisagreementMs": disagreement,
            "skippedWordIndexes": skipped,
            "mandatoryReview": bool(skipped) or fallback,
        }
    )
    word_base += len(ws)
report = {
    "engine": "BASE checkpoint CTC",
    "backend": a.backend,
    "starPenalty": a.star_penalty,
    "wordGapExtraPenalty": 1.5,
    "skipPenalty": a.skip_penalty,
    "seconds": time.perf_counter() - started,
    "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
    "checkpointFrames": a.checkpoint_frames,
    "skippedWords": sum(w["skipped"] for w in words),
    "starFrames": len(star_frames),
    "frameCount": len(emissions),
    "ranges": ranges,
    "words": words,
    "confidenceRows": confidence,
}
Path(a.output).write_text(json.dumps(report, indent=2))
print(
    json.dumps(
        {
            k: v
            for k, v in report.items()
            if k not in ["ranges", "words", "confidenceRows"]
        }
    )
)
