"""Score against two-model agreement; agreement is not human truth or independent of MMS."""

import argparse
import json
import math
import re
from pathlib import Path


def trusted(a, b, tolerance=80):
    return (
        a is not None
        and b is not None
        and a["word"] == b["word"]
        and all(
            isinstance(w.get(k), (int, float))
            for w in (a, b)
            for k in ("startMs", "endMs")
        )
        and all(w["endMs"] > w["startMs"] for w in (a, b))
        and max(abs(a[k] - b[k]) for k in ("startMs", "endMs")) <= tolerance
    )


def summarize(rows):
    if not rows:
        return {
            "scoredSentences": 0,
            "headCuts": None,
            "tailCuts": None,
            "medianAbsMs": None,
            "p95AbsMs": None,
        }
    errors = sorted(abs(r[k]) for r in rows for k in ("startErrorMs", "endErrorMs"))
    return {
        "scoredSentences": len(rows),
        "headCuts": sum(r["startErrorMs"] > 30 for r in rows),
        "tailCuts": sum(r["endErrorMs"] < -30 for r in rows),
        "medianAbsMs": errors[math.ceil(0.5 * len(errors)) - 1],
        "p95AbsMs": errors[math.ceil(0.95 * len(errors)) - 1],
    }


def main():
    p = argparse.ArgumentParser()
    for name in ["transcript", "whisper", "mms", "output"]:
        p.add_argument("--" + name, required=True)
    p.add_argument("--dtw")
    p.add_argument("--production")
    p.add_argument("--production-report")
    p.add_argument("--dtw-ra")
    args = p.parse_args()
    load = lambda f: json.loads(Path(f).read_text())
    doc = load(args.transcript)
    whisper = load(args.whisper)
    mms = load(args.mms)
    sentences = doc["sentences"]
    a = {(w["sentence"], w["wordIndex"]): w for w in whisper["words"]}
    b = {(w["sentence"], w["wordIndex"]): w for w in mms["words"]}
    evidence = []
    reference = {}
    methods = {"subtitle": [], "subtitle-protected": [], "mms": [], "mms-protected": []}
    for si, s in enumerate(sentences):
        keys = sorted(k for k in a if k[0] == si)
        for k in keys:
            x = a[k]
            y = b.get(k)
            evidence.append(
                {
                    "sentence": si,
                    "wordIndex": k[1],
                    "word": x["word"],
                    "whisper": x,
                    "mms": y,
                    "trusted": trusted(x, y),
                }
            )
        first, last = (keys[0], keys[-1]) if keys else (None, None)
        if (
            first
            and last
            and trusted(a.get(first), b.get(first))
            and trusted(a.get(last), b.get(last))
        ):
            reference[si] = {
                "startMs": (a[first]["startMs"] + b[first]["startMs"]) / 2,
                "endMs": (a[last]["endMs"] + b[last]["endMs"]) / 2,
            }
        subtitle = {"startMs": s["startMs"], "endMs": s["endMs"], "fallback": True}
        mfirst, mlast = b.get(first), b.get(last)
        valid = (
            mfirst
            and mlast
            and mfirst["startMs"] is not None
            and mlast["endMs"] is not None
            and mlast["endMs"] > mfirst["startMs"]
        )
        methods["subtitle"].append(subtitle)
        methods["mms"].append(
            {"startMs": mfirst["startMs"], "endMs": mlast["endMs"], "fallback": False}
            if valid
            else subtitle
        )
    # Fixed margins, independent of measured consensus. Clamp only in non-overlapping gaps.
    for source, target in [
        ("subtitle", "subtitle-protected"),
        ("mms", "mms-protected"),
    ]:
        ranges = methods[source]
        for i, r in enumerate(ranges):
            start = max(0, r["startMs"] - 80)
            end = min(doc["durationMs"], r["endMs"] + 120)
            if i and ranges[i - 1]["endMs"] <= r["startMs"]:
                start = max(start, (ranges[i - 1]["endMs"] + r["startMs"]) / 2)
            if i + 1 < len(ranges) and r["endMs"] <= ranges[i + 1]["startMs"]:
                end = min(end, (r["endMs"] + ranges[i + 1]["startMs"]) / 2)
            methods[target].append({**r, "startMs": start, "endMs": end})
    if args.dtw:
        d = load(args.dtw)
        methods["dtw"] = [
            {
                "startMs": s["timeStartMs"],
                "endMs": s["timeEndMs"],
                "fallback": s["timeStartMs"] is None or s["timeEndMs"] is None,
            }
            for s in d["segments"]
        ]
    if args.production:
        d = load(args.production)
        assert [s["text"] for s in d["segments"]] == [s["text"] for s in sentences]
        methods["production"] = [
            {"startMs": s["timeStartMs"], "endMs": s["timeEndMs"], "fallback": False}
            for s in d["segments"]
        ]
    if args.production_report:
        d = load(args.production_report)
        methods["production"] = d["ranges"]
        methods["production-protected"] = [
            dict(r, fallback=d["ranges"][i]["fallback"])
            for i, r in enumerate(d["protectedRanges"])
        ]
    if args.dtw_ra:
        import difflib

        d = load(args.dtw_ra)
        timeline = d["wordTimeline"]
        norm = lambda t: re.sub(r"[^a-z0-9']", "", t.lower().replace("’", "'"))
        keys = sorted(a)
        matcher = difflib.SequenceMatcher(
            a=[norm(a[k]["word"]) for k in keys],
            b=[norm(w["text"]) for w in timeline],
            autojunk=False,
        )
        mapping = {}
        for block in matcher.get_matching_blocks():
            for j in range(block.size):
                mapping[keys[block.a + j]] = timeline[block.b + j]
        methods["dtw-ra"] = []
        for i, s in enumerate(sentences):
            keys_i = [k for k in keys if k[0] == i]
            first = mapping.get(keys_i[0])
            last = mapping.get(keys_i[-1])
            valid = first and last and last["endTime"] > first["startTime"]
            methods["dtw-ra"].append(
                {
                    "startMs": first["startTime"] * 1000,
                    "endMs": last["endTime"] * 1000,
                    "fallback": False,
                }
                if valid
                else methods["subtitle"][i]
            )
    # Compare candidate methods with the same production subtitle-window gate.
    for name in ["mms", "dtw-ra"]:
        if name not in methods:
            continue
        guarded = []
        for i, r in enumerate(methods[name]):
            sub = methods["subtitle"][i]
            valid = (
                not r["fallback"]
                and r["startMs"] >= 0
                and r["endMs"] <= doc["durationMs"]
                and abs(r["startMs"] - sub["startMs"]) <= 1500
                and abs(r["endMs"] - sub["endMs"]) <= 1500
                and r["startMs"] < sub["endMs"]
                and r["endMs"] > sub["startMs"]
            )
            guarded.append(r if valid else sub)
        methods[name + "-production-window"] = guarded
    scores = {}
    for name, ranges in methods.items():
        rows = []
        for si, ref in reference.items():
            r = ranges[si]
            if r["startMs"] is None or r["endMs"] is None:
                continue
            rows.append(
                {
                    "sentence": si,
                    "startErrorMs": r["startMs"] - ref["startMs"],
                    "endErrorMs": r["endMs"] - ref["endMs"],
                }
            )
        scores[name] = {
            **summarize(rows),
            "unavailableBoundarySentences": sum(r["fallback"] for r in ranges),
            "ranges": ranges,
            "errors": rows,
        }
    report = {
        "referenceKind": "two-model consensus, not human truth; MMS evaluation shares the reference and is selection-biased",
        "agreementMs": 80,
        "cutThresholdMs": 30,
        "sentenceCount": len(sentences),
        "trustedSentences": len(reference),
        "trustedWords": sum(w["trusted"] for w in evidence),
        "totalWords": len(evidence),
        "reference": reference,
        "scores": scores,
        "words": evidence,
    }
    Path(args.output).write_text(json.dumps(report, indent=2))
    print(
        json.dumps(
            {
                k: v
                for k, v in report.items()
                if k not in ["scores", "words", "reference"]
            }
        )
    )


if __name__ == "__main__":
    main()
