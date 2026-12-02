"""Enumerate every round-five >300ms endpoint against frozen references.

Cause labels are a documented review of transcript/independent ASR evidence,
not a claim of human <=50ms annotation or proof that MMS is always correct.
"""

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

p = argparse.ArgumentParser()
for name in ["transcript", "candidate", "playback", "reference", "asr", "output"]:
    p.add_argument("--" + name, required=True)
a = p.parse_args()
load = lambda f: json.loads(Path(f).read_text())
doc, candidate, playback, reference, asr = map(
    load, [a.transcript, a.candidate, a.playback, a.reference, a.asr]
)
playback = playback["candidates"]["base-global-t4"]["ranges"]
refs = reference["referenceRanges"]
repeated = {
    10,
    26,
    27,
    28,
    29,
    37,
    38,
    39,
    40,
    64,
    65,
    87,
    88,
    101,
    102,
    121,
    122,
    123,
    124,
    129,
    130,
    131,
}
propagation = {30, 31, 32, 33, 34, 89, 126, 127, 128}
categories = {
    **{
        i: (
            "repeated_or_corrupt_transcript",
            "原文有重复句/重复片段或 OCR 损坏；同时间原轨独立 ASR 只出现一次对应内容。",
        )
        for i in repeated
    },
    **{
        i: (
            "neighbor_repetition_propagation",
            "邻接或紧随重复片段的错位传播推断；该句本身不一定有文字错误。",
        )
        for i in propagation
    },
    35: (
        "missing_spoken_phrase",
        "原轨独立 ASR 包含 does demand that you run Windows，当前该句缺失这一段。",
    ),
    46: (
        "background_word",
        "原文末尾残留数字 7；独立 ASR 的 scripts 后没有 seven，需用 skip 弧而非硬分配时间。",
    ),
    74: (
        "acoustic_boundary_uncertain",
        "1080p 已按 ten eighty p 归一化；句首仍有模型差异，不能仅凭数字出现归因于读法。",
    ),
    81: (
        "padding_crosses_error_threshold",
        "原始终点差 280ms；增加 120ms 播放余量后超过 300ms。存在 CPU 缩写，但没有词表缺字证据。",
    ),
    118: (
        "acoustic_boundary_uncertain",
        "USB 已字母展开，DACs 读法与弱尾音可能影响边界；当前仅模型/ASR 证据，未证明具体声学原因。",
    ),
}
rows = []
for i, (sentence, core, ref, play) in enumerate(
    zip(doc["sentences"], candidate["ranges"], refs, playback, strict=True)
):
    errors = {k: play[k] - ref[k] for k in ["startMs", "endMs"]}
    if max(map(abs, errors.values())) <= 300:
        continue
    category, reason = categories[i]
    lo = min(core["startMs"], ref["startMs"]) - 2000
    hi = max(core["endMs"], ref["endMs"]) + 2000
    rows.append(
        {
            "sentence": i,
            "subtitleStartMs": sentence["startMs"],
            "text": sentence["text"],
            "textSha256": hashlib.sha256(sentence["text"].encode()).hexdigest(),
            "baseCore": core,
            "basePlayback": play,
            "mmsCore": ref,
            "playbackErrorMs": errors,
            "category": category,
            "reason": reason,
            "independentAsrContext": " ".join(
                w["word"] for w in asr["words"] if lo <= w["startMs"] < hi
            ),
        }
    )
primary = []
for v in reference["verification"]:
    i = v["sentence"]
    for side, key in [("head", "startMs"), ("tail", "endMs")]:
        if not v[side + "Verified"]:
            continue
        vad = refs[i][key] - v[side + "VadErrorMs"]
        error = playback[i][key] - vad
        if abs(error) > 300:
            row = next(r for r in rows if r["sentence"] == i)
            primary.append(
                {**row, "endpoint": side, "vadBoundaryMs": vad, "errorToVadMs": error}
            )
result = {
    "indexing": "zero-based, matching frozen round-four/five fixtures",
    "primaryEndpoints": primary,
    "auxiliarySentences": rows,
    "primaryCauseCounts": dict(Counter(r["category"] for r in primary)),
    "auxiliaryCauseCounts": dict(Counter(r["category"] for r in rows)),
    "note": "Categories are evidence-based hypotheses. Independent ASR is not timing ground truth. No unsupported-letter or music-only cause was confirmed. Prior MMS had a star output column but no star tokens in its target.",
}
Path(a.output).write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(
    json.dumps(
        {
            "primaryEndpoints": len(primary),
            "auxiliarySentences": len(rows),
            "primaryCauseCounts": result["primaryCauseCounts"],
            "auxiliaryCauseCounts": result["auxiliaryCauseCounts"],
        },
        ensure_ascii=False,
    )
)
