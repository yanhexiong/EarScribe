"""Supplemental 80% crops with actual RapidOCR word boxes, no guessed geometry."""

import argparse, json, time, resource
from pathlib import Path
import cv2
from rapidocr import RapidOCR, LangRec, OCRVersion

p = argparse.ArgumentParser()
p.add_argument("--manifest", required=True)
p.add_argument("--output", required=True)
a = p.parse_args()
engine = RapidOCR(
    params={
        "EngineConfig.onnxruntime.intra_op_num_threads": 2,
        "EngineConfig.onnxruntime.inter_op_num_threads": 2,
        "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
        "Det.limit_type": "max",
        "Det.limit_side_len": 1280,
        "Rec.lang_type": LangRec.EN,
        "Rec.ocr_version": OCRVersion.PPOCRV5,
    }
)
start = time.perf_counter()
observations = []
for row in json.loads(Path(a.manifest).read_text()):
    image = cv2.imread(row["path"])
    r = engine(image[: round(image.shape[0] * 0.8)], return_word_box=True)
    words = []

    def collect(value):
        if isinstance(value, (list, tuple)):
            if (
                len(value) == 3
                and isinstance(value[0], str)
                and isinstance(value[1], (int, float))
            ):
                text, score, box = value
                box = box.tolist() if hasattr(box, "tolist") else box
                if text and len(box) == 4:
                    words.append(
                        {
                            "text": text,
                            "confidence": float(score),
                            "bounds": {
                                "left": min(x[0] for x in box),
                                "right": max(x[0] for x in box),
                                "top": min(x[1] for x in box),
                                "bottom": max(x[1] for x in box),
                            },
                        }
                    )
            else:
                for child in value:
                    collect(child)

    collect(r.word_results)
    observations.append({"atMs": row["atMs"], "words": words})
Path(a.output).write_text(
    json.dumps(
        {
            "observations": observations,
            "seconds": time.perf_counter() - start,
            "peakMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
        }
    )
)
