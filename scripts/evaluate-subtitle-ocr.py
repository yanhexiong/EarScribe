"""Opt-in OCR audit on explicitly supplied crops; never reads the application database.

Samples JSON: [{"second": 10, "reference": "...", "default": "/...jpg",
               "complete": "/...jpg", "english": "/...jpg"}].
Use the installed local OCR Python. Models are from RapidOCR's pinned model registry.
"""
import argparse
import json
import re
import statistics
import time
from pathlib import Path


def words(text):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", text.lower().replace("’", "'"))


def edit_distance(reference, hypothesis):
    row = list(range(len(hypothesis) + 1))
    for index, expected in enumerate(reference, 1):
        next_row = [index]
        for column, actual in enumerate(hypothesis, 1):
            next_row.append(min(row[column] + 1, next_row[-1] + 1,
                                row[column - 1] + (expected != actual)))
        row = next_row
    return row[-1]


def summarize(rows):
    summaries = {}
    for profile in dict.fromkeys(row["profile"] for row in rows):
        items = [row for row in rows if row["profile"] == profile]
        captions = [row for row in items if words(row["reference"])]
        blanks = [row for row in items if not words(row["reference"])]
        reference_words = sum(len(words(row["reference"])) for row in captions)
        errors = sum(edit_distance(words(row["reference"]), words(row["hypothesis"]))
                     for row in captions)
        summaries[profile] = {
            "captionFrames": len(captions),
            "exactCaptionFrames": sum(words(row["reference"]) == words(row["hypothesis"])
                                      for row in captions),
            "referenceWords": reference_words,
            "wordErrors": errors,
            "wer": errors / reference_words if reference_words else None,
            "emptyFrames": len(blanks),
            "falsePositiveEmptyFrames": sum(bool(words(row["hypothesis"])) for row in blanks),
            "meanSeconds": statistics.mean(row["seconds"] for row in items),
        }
    return summaries


def recognize(samples):
    import cv2
    from rapidocr import RapidOCR, LangRec, OCRVersion

    shared = {"EngineConfig.onnxruntime.intra_op_num_threads": 2,
              "EngineConfig.onnxruntime.inter_op_num_threads": 2}
    baseline = RapidOCR(params=shared)
    english = RapidOCR(params={**shared, "Rec.lang_type": LangRec.EN,
                               "Rec.ocr_version": OCRVersion.PPOCRV5,
                               "Det.limit_type": "max", "Det.limit_side_len": 1280})
    profiles = [
        ("default-ch-v4", "default", baseline, False),
        ("complete-ch-v4", "complete", baseline, False),
        ("english-en-v5", "english", english, False),
        ("english-white-en-v5", "english", english, True),
    ]
    rows = []
    for sample in samples:
        for name, crop_name, engine, separate_white in profiles:
            image = cv2.imread(sample[crop_name])
            if image is None:
                raise ValueError("Cannot read supplied crop: " + sample[crop_name])
            started = time.perf_counter()
            if separate_white:
                # Experimental profile for white subtitles, not a general image default.
                image = cv2.cvtColor(255 - cv2.inRange(image, (220, 220, 220), (255, 255, 255)),
                                     cv2.COLOR_GRAY2BGR)
            result = engine(image)
            elapsed = time.perf_counter() - started
            lines = [] if result.txts is None else [
                {"text": text, "confidence": float(score), "box": box.tolist()}
                for text, score, box in zip(result.txts, result.scores, result.boxes)
            ]
            lines.sort(key=lambda line: min(point[1] for point in line["box"]))
            # Match the application's English line filter, including any background false positives.
            kept = [line["text"] for line in lines if re.search("[a-zA-Z]", line["text"])
                    and not re.search("[\u3400-\u9fff]", line["text"])]
            rows.append({"profile": name, "second": sample["second"],
                         "reference": sample["reference"], "hypothesis": " ".join(kept),
                         "seconds": elapsed, "lines": lines})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--samples", type=Path)
    inputs.add_argument("--score-only", type=Path, help="Score saved rows, without model calls")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.score_only:
        data = json.loads(args.score_only.read_text())
        rows = data["rows"] if isinstance(data, dict) else data
    else:
        rows = recognize(json.loads(args.samples.read_text()))
    report = {"normalization": "lowercase; preserve numbers/contractions; ignore punctuation",
              "timing": "per-frame inference/preprocessing only; excludes model startup and frame extraction",
              "summaries": summarize(rows), "rows": rows}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(report["summaries"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
