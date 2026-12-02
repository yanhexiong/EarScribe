#!/usr/bin/env python3
"""Compare the current bilingual OCR passes with one PP-OCRv5 Chinese recognizer."""

import argparse
import hashlib
import json
import re
import statistics
import sys
import time
from pathlib import Path


def words(text):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", text.lower().replace("’", "'"))


def han_chars(text):
    return re.findall(r"[\u3400-\u9fff]", text)


def edit_distance(reference, hypothesis):
    previous = list(range(len(hypothesis) + 1))
    for row, expected in enumerate(reference, 1):
        current = [row]
        for column, actual in enumerate(hypothesis, 1):
            current.append(
                min(
                    previous[column] + 1,
                    current[column - 1] + 1,
                    previous[column - 1] + (expected != actual),
                )
            )
        previous = current
    return previous[-1]


def label_samples(samples, reference_segments):
    labeled = []
    for sample in samples:
        at_ms = round(sample["index"] * 250)
        segment = min(
            reference_segments,
            key=lambda row: min(
                abs(at_ms - row["startMs"]),
                abs(at_ms - row["endMs"]),
                0 if row["startMs"] <= at_ms <= row["endMs"] else 10**12,
            ),
        )
        # The burned subtitle may appear just before the audio/forced-alignment start
        # and remain visible briefly after the end.
        distance = min(abs(at_ms - segment["startMs"]), abs(at_ms - segment["endMs"]))
        has_caption = (
            segment["startMs"] <= at_ms <= segment["endMs"] or distance <= 400
        )
        labeled.append(
            {
                **sample,
                "atMs": at_ms,
                "referenceEnglish": segment["english"] if has_caption else "",
                "referenceChinese": segment["chinese"] if has_caption else "",
                "segmentOrdinal": segment["ordinal"] if has_caption else None,
            }
        )
    return labeled


def line_text(result):
    if result.txts is None:
        return []
    return [
        {"text": str(text), "confidence": float(score), "box": box.tolist()}
        for text, score, box in zip(result.txts, result.scores, result.boxes)
    ]


def split_outputs(lines):
    english = [line["text"] for line in lines if not han_chars(line["text"])]
    chinese = [line["text"] for line in lines if han_chars(line["text"])]
    return " ".join(english), "".join(chinese)


def line_bounds(line):
    points = line["box"]
    return (
        min(point[0] for point in points),
        min(point[1] for point in points),
        max(point[0] for point in points),
        max(point[1] for point in points),
    )


def same_line(first, second):
    ax, ay, ar, ab = line_bounds(first)
    bx, by, br, bb = line_bounds(second)
    intersection = max(0, min(ar, br) - max(ax, bx)) * max(0, min(ab, bb) - max(ay, by))
    area_a = max(0, ar - ax) * max(0, ab - ay)
    area_b = max(0, br - bx) * max(0, bb - by)
    return intersection / max(1, min(area_a, area_b)) > 0.6


def baseline_language_lines(english_lines, chinese_lines):
    chinese = [line for line in chinese_lines if han_chars(line["text"])]
    english = [line for line in english_lines if re.search(r"[A-Za-z]", line["text"]) and not han_chars(line["text"])]
    english = [line for line in english if not any(same_line(line, zh) for zh in chinese)]
    return english, chinese


def summarize(rows):
    result = {}
    for field, ref_field, normalizer in (
        ("english", "referenceEnglish", words),
        ("chinese", "referenceChinese", han_chars),
    ):
        caption_rows = [row for row in rows if normalizer(row[ref_field])]
        blank_rows = [row for row in rows if not normalizer(row[ref_field])]
        ref_total = sum(len(normalizer(row[ref_field])) for row in caption_rows)
        errors = sum(
            edit_distance(normalizer(row[ref_field]), normalizer(row[field]))
            for row in caption_rows
        )
        result[field] = {
            "captionSamples": len(caption_rows),
            "referenceUnits": ref_total,
            "editErrors": errors,
            "rate": errors / ref_total if ref_total else None,
            "exactCaptionSamples": sum(
                normalizer(row[ref_field]) == normalizer(row[field])
                for row in caption_rows
            ),
            "emptySamples": len(blank_rows),
            "falsePositiveEmptySamples": sum(
                bool(normalizer(row[field])) for row in blank_rows
            ),
        }
    return result


def resolve_model_type(model_path, model_type=None):
    if model_type is not None:
        return model_type
    return "server" if "server" in model_path.name.lower() else "mobile"


def run(samples_path, reference_path, output, model_path, model_type=None):
    import cv2
    import numpy as np
    from rapidocr import RapidOCR, LangRec, OCRVersion, ModelType
    from rapidocr.ch_ppocr_det.utils import TextDetOutput
    from subtitle_ocr_box_reuse import DetectionBoxCache, ReuseTextDetector

    samples = json.loads(samples_path.read_text())
    reference_segments = json.loads(reference_path.read_text())["segments"]
    rows = label_samples(samples, reference_segments)
    thread_budget = 2
    shared = {
        "EngineConfig.onnxruntime.intra_op_num_threads": thread_budget,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
        "Det.limit_type": "max",
        "Det.limit_side_len": 1280,
    }
    baseline_english = RapidOCR(
        params={
            **shared,
            "Rec.lang_type": LangRec.EN,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
        }
    )
    baseline_chinese = RapidOCR(params=shared)
    detector_cfg = baseline_english.cfg.Det
    if detector_cfg != baseline_chinese.cfg.Det:
        raise ValueError("Baseline EN/ZH detector configurations differ")
    detector_cache = DetectionBoxCache(np, TextDetOutput)
    for engine in (baseline_english, baseline_chinese):
        engine.text_det = ReuseTextDetector(engine.text_det, detector_cache)

    model_path = model_path.resolve()
    model_type = resolve_model_type(model_path, model_type)
    rapid_model_type = ModelType.SERVER if model_type == "server" else ModelType.MOBILE
    candidate = RapidOCR(
        params={
            **shared,
            "Rec.lang_type": LangRec.CH,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
            "Rec.model_type": rapid_model_type,
            "Rec.model_path": str(model_path),
        }
    )
    if candidate.cfg.Det != detector_cfg:
        raise ValueError("Candidate detector must match the R25 baseline")

    for row in rows:
        image = cv2.imread(str(row["image"]))
        if image is None:
            raise ValueError(f"Cannot read frame crop: {row['image']}")
        if row is rows[0]:
            baseline_english(image)
            baseline_chinese(image)
            candidate(image)

        start = time.perf_counter()
        english_lines = line_text(baseline_english(image))
        chinese_lines = line_text(baseline_chinese(image))
        row["baselineSeconds"] = time.perf_counter() - start
        baseline_english_lines, baseline_chinese_lines = baseline_language_lines(english_lines, chinese_lines)
        row["baselineLines"] = {"english": baseline_english_lines, "chinese": baseline_chinese_lines}
        row["baselineEnglish"], row["baselineChinese"] = split_outputs(
            baseline_english_lines + baseline_chinese_lines
        )

        start = time.perf_counter()
        candidate_lines = line_text(candidate(image))
        row["candidateSeconds"] = time.perf_counter() - start
        row["candidateLines"] = candidate_lines
        row["candidateEnglish"], row["candidateChinese"] = split_outputs(candidate_lines)

    for field in ("baselineSeconds", "candidateSeconds"):
        timing = [row[field] for row in rows]
        print(
            f"{field}: total={sum(timing):.3f}s mean={statistics.mean(timing):.3f}s "
            f"median={statistics.median(timing):.3f}s",
            flush=True,
        )
    report = {
        "sampleCount": len(rows),
        "runtimePython": sys.version,
        "perSessionIntraThreads": thread_budget,
        "sampleManifestSha256": hashlib.sha256(samples_path.read_bytes()).hexdigest(),
        "referenceSha256": hashlib.sha256(reference_path.read_bytes()).hexdigest(),
        "candidateModel": str(model_path),
        "candidateModelType": model_type,
        "candidateModelSha256": hashlib.sha256(model_path.read_bytes()).hexdigest(),
        "onnxCharacterMetadataPresent": bool(
            candidate.text_rec.session.session.get_modelmeta().custom_metadata_map.get(
                "character"
            )
        ),
        "metricNormalization": {
            "english": "lowercase, apostrophe normalization, [a-z0-9]+(?:'[a-z0-9]+)*",
            "chinese": "Han characters [\\u3400-\\u9fff] only",
            "subtitleTiming": "nearest aligned cue with <=400ms start/end lead or hold tolerance",
            "note": "Fixed-frame screening metrics use per-crop manual EN/ZH text and do not reproduce the 774-frame cleanup, grouping and merge pipeline. Use only to select a full-run candidate.",
        },
        "baseline": summarize(
            [
                {**row, "english": row["baselineEnglish"], "chinese": row["baselineChinese"]}
                for row in rows
            ]
        ),
        f"singleChineseV5{model_type.title()}": summarize(
            [
                {**row, "english": row["candidateEnglish"], "chinese": row["candidateChinese"]}
                for row in rows
            ]
        ),
        "rows": rows,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "rows"}, ensure_ascii=False, indent=2))
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--model-type", choices=("mobile", "server"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    run(args.samples, args.reference, args.output, args.model, args.model_type)
