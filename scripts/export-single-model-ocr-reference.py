#!/usr/bin/env python3
"""Export one saved local OCR job's read-only keyframe and baseline evidence."""

import argparse
import hashlib
import json
import sqlite3
from pathlib import Path


def export_job(database: Path, job_id: str, output: Path) -> dict:
    uri = f"file:{database.resolve()}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    try:
        rows = connection.execute(
            """SELECT payload_key, json FROM record_payloads
               WHERE collection='jobs' AND record_id=? AND kind='checkpoint'
               ORDER BY position""",
            (job_id,),
        ).fetchall()
    finally:
        connection.close()

    plans = [(key, json.loads(payload)) for key, payload in rows if key.startswith("ocrKeyframePlan-")]
    if len(plans) != 1:
        raise ValueError(f"Expected one OCR keyframe plan, found {len(plans)}")
    plan_key, plan = plans[0]

    baseline_frames = []
    performance = None
    text_processing_config = None
    for key, payload in rows:
        if key.startswith("ocr-frames-"):
            baseline_frames.extend(json.loads(payload))
        elif key == "ocrPerformance":
            performance = json.loads(payload)
        elif key == "textProcessingConfig":
            text_processing_config = json.loads(payload)
    baseline_frames.sort(key=lambda frame: frame["atMs"])
    if not baseline_frames or any(frame["atMs"] != index * 250 for index, frame in enumerate(baseline_frames)):
        raise ValueError("Saved baseline frames are not a complete 4 fps timeline")

    frames_by_time = {frame["atMs"]: frame for frame in baseline_frames}
    entries = []
    coverage = [0] * len(baseline_frames)
    for index, entry in enumerate(plan["entries"]):
        at_ms = entry["atMs"]
        start_index = entry["startIndex"]
        end_index = entry["endIndex"]
        if at_ms != start_index * 250 or not 0 <= start_index < end_index <= len(baseline_frames):
            raise ValueError(f"Invalid keyframe range at plan entry {index}")
        crop = Path(entry["filename"])
        if not crop.is_file():
            raise FileNotFoundError(crop)
        if at_ms not in frames_by_time:
            raise ValueError(f"No saved baseline recognition at {at_ms} ms")
        if frames_by_time[at_ms].get("recognitionAtMs") != at_ms:
            raise ValueError(f"No matching baseline recognition at {at_ms} ms")
        for frame_index in range(start_index, end_index):
            coverage[frame_index] += 1
        entries.append(
            {
                "index": index,
                "atMs": at_ms,
                "startIndex": start_index,
                "endIndex": end_index,
                "image": str(crop.resolve()),
                "imageSha256": hashlib.sha256(crop.read_bytes()).hexdigest(),
                "baselineLines": frames_by_time[at_ms]["lines"],
            }
        )
    if any(count != 1 for count in coverage):
        raise ValueError("Keyframe plan does not cover each sampled frame exactly once")

    connection = sqlite3.connect(uri, uri=True)
    try:
        task = connection.execute(
            "SELECT json FROM records WHERE collection='jobs' AND id=?", (job_id,)
        ).fetchone()
        material_id = json.loads(task[0])["input"]["materialId"] if task else None
        video = (
            connection.execute(
                "SELECT json FROM records WHERE collection='videoSources' AND id=?",
                (material_id,),
            ).fetchone()
            if material_id
            else None
        )
    finally:
        connection.close()
    source = json.loads(video[0]) if video else None

    report = {
        "jobId": job_id,
        "databaseSha256": hashlib.sha256(database.read_bytes()).hexdigest(),
        "keyframePlanKey": plan_key,
        "sampledFrameCount": len(baseline_frames),
        "selectedFrameCount": len(entries),
        "samplePeriodMs": 250,
        "durationMs": source["durationMs"] if source else baseline_frames[-1]["atMs"] + 250,
        "baselinePerformance": performance,
        "textProcessingConfig": text_processing_config,
        "entries": entries,
        "baselineFrames": baseline_frames,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = export_job(args.database, args.job_id, args.output)
    print(
        json.dumps(
            {
                "jobId": report["jobId"],
                "sampledFrameCount": report["sampledFrameCount"],
                "selectedFrameCount": report["selectedFrameCount"],
                "baselineOcrWallSeconds": report["baselinePerformance"]["wallSeconds"],
                "output": str(args.output.resolve()),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
