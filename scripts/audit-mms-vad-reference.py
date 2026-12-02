"""Compare candidates against vocal MMS, reporting all locatable and VAD-verified subsets.
MMS shares the reference: its zero residual is NOT independent accuracy evidence.
"""

import argparse
import difflib
import json
import math
from pathlib import Path

from alignment_normalization import tokens


def quantile(values, q):
    return sorted(values)[math.ceil(len(values) * q) - 1] if values else None


def distribution(values):
    return {
        "n": len(values),
        "medianMs": quantile(values, 0.5),
        "p95Ms": quantile(values, 0.95),
        "medianAbsMs": quantile([abs(v) for v in values], 0.5),
        "p95AbsMs": quantile([abs(v) for v in values], 0.95),
    }


def ranges_from_mms(doc, data):
    lookup = {(w["sentence"], w["wordIndex"]): w for w in data["words"]}
    result = []
    for i, s in enumerate(doc["sentences"]):
        first = lookup.get((i, 0))
        last = lookup.get((i, len(tokens(s["text"])) - 1))
        valid = (
            first
            and last
            and first["startMs"] is not None
            and first["endMs"] is not None
            and last["startMs"] is not None
            and last["endMs"] is not None
            and first["endMs"] > first["startMs"]
            and last["endMs"] > last["startMs"]
            and 0 <= first["startMs"] < last["endMs"] <= doc["durationMs"] + 100
        )
        result.append(
            {
                "startMs": first["startMs"],
                "endMs": min(doc["durationMs"], last["endMs"]),
                "fallback": False,
            }
            if valid
            else {"startMs": s["startMs"], "endMs": s["endMs"], "fallback": True}
        )
    return result


def protected(ranges, duration):
    out = []
    for i, r in enumerate(ranges):
        prev = ranges[i - 1] if i else None
        nxt = ranges[i + 1] if i + 1 < len(ranges) else None
        overlap = (prev and prev["endMs"] > r["startMs"]) or (
            nxt and nxt["startMs"] < r["endMs"]
        )
        lower = math.ceil((prev["endMs"] + r["startMs"]) / 2) if prev else 0
        upper = math.floor((nxt["startMs"] + r["endMs"]) / 2) if nxt else duration
        out.append(
            dict(
                r,
                startMs=max(lower, r["startMs"] - 80),
                endMs=min(upper, r["endMs"] + 120),
            )
            if not overlap
            else dict(r)
        )
    return out


def score(ranges, refs, indexes):
    rows = []
    for i in indexes:
        r, ref = ranges[i], refs[i]
        rows.append(
            {
                "sentence": i,
                "startErrorMs": r["startMs"] - ref["startMs"],
                "endErrorMs": r["endMs"] - ref["endMs"],
                "fallback": r["fallback"],
            }
        )
    errors = [abs(r[k]) for r in rows for k in ["startErrorMs", "endErrorMs"]]
    return {
        "sentences": len(rows),
        "headCuts": sum(r["startErrorMs"] > 30 for r in rows) if rows else None,
        "tailCuts": sum(r["endErrorMs"] < -30 for r in rows) if rows else None,
        "medianAbsMs": quantile(errors, 0.5),
        "p95AbsMs": quantile(errors, 0.95),
        "fallbacks": sum(r["fallback"] for r in rows),
        "allCorpusFallbacks": sum(r["fallback"] for r in ranges),
        "start": distribution([r["startErrorMs"] for r in rows]),
        "end": distribution([r["endErrorMs"] for r in rows]),
        "rows": rows,
    }


def main():
    p = argparse.ArgumentParser()
    for k in [
        "transcript",
        "mms-original",
        "mms-vocals",
        "vad",
        "dtw-original",
        "dtw-vocals",
        "output",
    ]:
        p.add_argument("--" + k, required=True)
    for k in ["dtw-ra-original", "dtw-ra-vocals"]:
        p.add_argument("--" + k)
    p.add_argument("--client-vad")
    a = p.parse_args()
    load = lambda x: json.loads(Path(x).read_text())
    doc = load(a.transcript)
    sentences = doc["sentences"]
    duration = doc["durationMs"]
    vad = load(a.vad)
    mms = {t: load(getattr(a, "mms_" + t)) for t in ["original", "vocals"]}
    refs = ranges_from_mms(doc, mms["vocals"])
    eligible = [i for i, r in enumerate(refs) if not r["fallback"]]
    regions = vad["speech"]["vocals"]["regions"]
    verification = []
    vadrefs = {}
    both = []
    for i, r in enumerate(refs):
        if r["fallback"]:
            continue
        on = min(regions, key=lambda v: abs(v["startMs"] - r["startMs"]))
        off = min(regions, key=lambda v: abs(v["endMs"] - r["endMs"]))
        head = abs(on["startMs"] - r["startMs"]) <= 80
        tail = abs(off["endMs"] - r["endMs"]) <= 80
        verification.append(
            {
                "sentence": i,
                "headVerified": head,
                "tailVerified": tail,
                "headVadErrorMs": r["startMs"] - on["startMs"],
                "tailVadErrorMs": r["endMs"] - off["endMs"],
            }
        )
        if head and tail:
            both.append(i)
            vadrefs[i] = {"startMs": on["startMs"], "endMs": off["endMs"]}
    methods = {
        "subtitle-protected": protected(
            [
                {"startMs": s["startMs"], "endMs": s["endMs"], "fallback": True}
                for s in sentences
            ],
            duration,
        )
    }
    for track in ["original", "vocals"]:
        mr = ranges_from_mms(doc, mms[track])
        methods["mms-" + track] = mr
        methods["mms-protected-" + track] = protected(mr, duration)
        production = load(getattr(a, "dtw_" + track))
        methods["dtw-" + track] = production["ranges"]
        methods["dtw-protected-" + track] = [
            dict(r, fallback=production["ranges"][i]["fallback"])
            for i, r in enumerate(production["protectedRanges"])
        ]
        ra = getattr(a, "dtw_ra_" + track)
        if ra:
            timeline = load(ra)["wordTimeline"]
            source = [
                (i, w) for i, s in enumerate(sentences) for w in tokens(s["text"])
            ]
            normalized = lambda s: "".join(tokens(s))
            matcher = difflib.SequenceMatcher(
                a=[w for i, w in source],
                b=[normalized(w["text"]) for w in timeline],
                autojunk=False,
            )
            mapping = {}
            for block in matcher.get_matching_blocks():
                for k in range(block.size):
                    mapping[block.a + k] = timeline[block.b + k]
            ranges = []
            offset = 0
            for i, s in enumerate(sentences):
                n = len(tokens(s["text"]))
                first = mapping.get(offset)
                last = mapping.get(offset + n - 1)
                offset += n
                valid = (
                    first
                    and last
                    and first["endTime"] > first["startTime"]
                    and last["endTime"] > last["startTime"]
                    and 0
                    <= first["startTime"]
                    < last["endTime"]
                    <= duration / 1000 + 0.1
                )
                ranges.append(
                    {
                        "startMs": first["startTime"] * 1000,
                        "endMs": min(duration, last["endTime"] * 1000),
                        "fallback": False,
                    }
                    if valid
                    else {
                        "startMs": s["startMs"],
                        "endMs": s["endMs"],
                        "fallback": True,
                    }
                )
            methods["dtw-ra-" + track] = ranges
            methods["dtw-ra-protected-" + track] = protected(ranges, duration)
        # Cheap alternative: only snap to a UNIQUE speech onset/offset in +/-1 s.
        speech = vad["speech"][track]["regions"]
        ranges = []
        for s in sentences:
            starts = [
                v["startMs"] for v in speech if abs(v["startMs"] - s["startMs"]) <= 1000
            ]
            ends = [v["endMs"] for v in speech if abs(v["endMs"] - s["endMs"]) <= 1000]
            start = starts[0] if len(starts) == 1 else s["startMs"]
            end = ends[0] if len(ends) == 1 else s["endMs"]
            valid = 0 <= start < end <= duration
            ranges.append(
                {
                    "startMs": start if valid else s["startMs"],
                    "endMs": end if valid else s["endMs"],
                    "fallback": not valid or len(starts) != 1 or len(ends) != 1,
                }
            )
        methods["vad-local-protected-" + track] = protected(ranges, duration)
    if a.client_vad:
        speech = load(a.client_vad)["regions"]
        snapped = []
        for sub in sentences:
            starts = [
                r["startMs"]
                for r in speech
                if abs(r["startMs"] - sub["startMs"]) <= 1000
            ]
            ends = [
                r["endMs"] for r in speech if abs(r["endMs"] - sub["endMs"]) <= 1000
            ]
            start = starts[0] if len(starts) == 1 else sub["startMs"]
            end = ends[0] if len(ends) == 1 else sub["endMs"]
            valid = 0 <= start < end <= duration
            snapped.append(
                {
                    "startMs": start if valid else sub["startMs"],
                    "endMs": end if valid else sub["endMs"],
                    "fallback": not valid or len(starts) != 1 or len(ends) != 1,
                }
            )
        methods["silero-onnx-local-protected"] = protected(snapped, duration)
        methods["dtw-silero-fallback-protected"] = protected(
            [
                snapped[i] if r["fallback"] else r
                for i, r in enumerate(methods["dtw-original"])
            ],
            duration,
        )
    result = {
        "reference": "vocal MMS, not independent ground truth; MMS residuals are self-comparison. VAD-verified also scored against VAD below.",
        "sentenceCount": len(sentences),
        "mmsLocatable": len(eligible),
        "vadVerifiedHeads": sum(r["headVerified"] for r in verification),
        "vadVerifiedTails": sum(r["tailVerified"] for r in verification),
        "vadVerifiedBoth": len(both),
        "verification": verification,
        "subtitleDrift": {
            "start": distribution(
                [sentences[i]["startMs"] - refs[i]["startMs"] for i in eligible]
            ),
            "end": distribution(
                [sentences[i]["endMs"] - refs[i]["endMs"] for i in eligible]
            ),
            "over1500ms": sum(
                max(abs(sentences[i][k] - refs[i][k]) for k in ["startMs", "endMs"])
                > 1500
                for i in eligible
            ),
        },
        "scores": {},
        "referenceRanges": refs,
    }
    for name, ranges in methods.items():
        result["scores"][name] = {
            "allMms": score(ranges, refs, eligible),
            "verifiedMms": score(ranges, refs, both),
            "verifiedVad": score(ranges, vadrefs, both),
            "ranges": ranges,
        }
        heads = [
            ranges[v["sentence"]]["startMs"]
            - refs[v["sentence"]]["startMs"]
            + v["headVadErrorMs"]
            for v in verification
            if v["headVerified"]
        ]
        tails = [
            ranges[v["sentence"]]["endMs"]
            - refs[v["sentence"]]["endMs"]
            + v["tailVadErrorMs"]
            for v in verification
            if v["tailVerified"]
        ]
        result["scores"][name]["verifiedEndpointVad"] = {
            "heads": distribution(heads),
            "tails": distribution(tails),
            "headCuts": sum(v > 30 for v in heads),
            "tailCuts": sum(v < -30 for v in tails),
        }
    Path(a.output).write_text(json.dumps(result, indent=2))
    print(
        json.dumps(
            {
                k: v
                for k, v in result.items()
                if k not in ["scores", "verification", "referenceRanges"]
            }
        )
    )


if __name__ == "__main__":
    main()
