#!/usr/bin/env python3
"""Run one PP-OCRv5 bilingual recognizer over saved selected subtitle crops."""

import argparse
import concurrent.futures
import hashlib
import json
import statistics
import time
from pathlib import Path

_ENGINE = None
_CV2 = None


def initialize_worker(model: Path, intra_threads: int) -> None:
    global _ENGINE, _CV2
    import cv2
    from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR

    cv2.setNumThreads(1)
    _CV2 = cv2
    _ENGINE = RapidOCR(
        params={
            "EngineConfig.onnxruntime.intra_op_num_threads": intra_threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
            "Det.limit_type": "max",
            "Det.limit_side_len": 1280,
            "Rec.lang_type": LangRec.CH,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
            "Rec.model_type": ModelType.MOBILE,
            "Rec.model_path": str(model.resolve()),
        }
    )


def parse_lines(result) -> list[dict]:
    if not result.txts:
        return []
    word_rows = list(result.word_results or [])
    lines = []
    for index, (text, score, box) in enumerate(zip(result.txts, result.scores, result.boxes)):
        polygon = box.tolist() if hasattr(box, "tolist") else box
        line = {"text": str(text), "confidence": float(score), "box": polygon}
        if index < len(word_rows):
            words = []
            for word in word_rows[index]:
                if not isinstance(word, (tuple, list)) or len(word) != 3 or word[2] is None:
                    continue
                word_box = word[2].tolist() if hasattr(word[2], "tolist") else word[2]
                words.append(
                    {
                        "text": str(word[0]),
                        "left": min(point[0] for point in word_box),
                        "right": max(point[0] for point in word_box),
                    }
                )
            if words and " ".join(word["text"] for word in words) == " ".join(str(text).split()):
                line["wordSpans"] = words
        lines.append(line)
    return lines


def recognize(entry: dict) -> dict:
    image = _CV2.imread(entry["image"])
    if image is None:
        raise ValueError(f"Could not read crop: {entry['image']}")
    started = time.perf_counter()
    result = _ENGINE(image, return_word_box=True)
    wall_seconds = time.perf_counter() - started
    stages = list(result.elapse_list or [0, 0, 0])
    return {
        "index": entry["index"],
        "atMs": entry["atMs"],
        "startIndex": entry["startIndex"],
        "endIndex": entry["endIndex"],
        "lines": parse_lines(result),
        "wallSeconds": wall_seconds,
        "stageSeconds": {
            "detection": float(stages[0] or 0),
            "classification": float(stages[1] or 0),
            "recognition": float(stages[2] or 0),
        },
    }


def run(manifest_path: Path, model: Path, output: Path, workers: int, intra_threads: int) -> dict:
    manifest = json.loads(manifest_path.read_text())
    entries = manifest["entries"]
    if len(entries) != manifest["selectedFrameCount"] or len(entries) < 32:
        raise ValueError("Full run requires every selected crop from the saved keyframe plan")
    if workers * intra_threads > 8:
        raise ValueError("Candidate CPU budget must not exceed eight inference threads")

    started = time.perf_counter()
    with concurrent.futures.ProcessPoolExecutor(
        max_workers=workers,
        initializer=initialize_worker,
        initargs=(model, intra_threads),
    ) as pool:
        rows = list(pool.map(recognize, entries, chunksize=1))
    elapsed = time.perf_counter() - started
    if [row["index"] for row in rows] != list(range(len(entries))):
        raise ValueError("Candidate results are not in keyframe-plan order")

    stage_totals = {
        key: sum(row["stageSeconds"][key] for row in rows)
        for key in ("detection", "classification", "recognition")
    }
    image_walls = [row["wallSeconds"] for row in rows]
    report = {
        "candidate": "PP-OCRv5 Chinese mobile ONNX recognizer, bilingual lines",
        "sampledFrameCount": manifest["sampledFrameCount"],
        "selectedFrameCount": len(rows),
        "workerCount": workers,
        "intraThreadsPerWorker": intra_threads,
        "totalInferenceThreadBudget": workers * intra_threads,
        "returnWordBoxes": True,
        "manifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
        "modelSha256": hashlib.sha256(model.read_bytes()).hexdigest(),
        "wallSecondsIncludingWorkerStartup": elapsed,
        "perImageModelStageCpuSeconds": stage_totals,
        "perImageCallWallSeconds": {
            "sum": sum(image_walls),
            "mean": statistics.mean(image_walls),
            "median": statistics.median(image_walls),
            "p90": sorted(image_walls)[round((len(image_walls) - 1) * 0.9)],
        },
        "rows": rows,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--intra-threads", type=int, default=2)
    args = parser.parse_args()
    report = run(args.manifest, args.model, args.output, args.workers, args.intra_threads)
    print(
        json.dumps(
            {key: value for key, value in report.items() if key != "rows"},
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
