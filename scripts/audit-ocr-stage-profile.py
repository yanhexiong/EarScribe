"""Profile public RapidOCR stages and detector postprocessing on saved public frames."""

import argparse
import json
import time
import resource
from pathlib import Path
import cv2
from rapidocr import RapidOCR, LangRec, OCRVersion

p = argparse.ArgumentParser()
p.add_argument("--manifest", required=True)
p.add_argument("--output", required=True)
p.add_argument("--threads", type=int, default=2)
p.add_argument("--box-thresh", type=float, default=0.5)
p.add_argument("--unclip", type=float, default=1.6)
p.add_argument("--min-size", type=int, default=3)
p.add_argument("--no-cls", action="store_true")
p.add_argument("--cv-threads", type=int)
p.add_argument("--reuse-boxes", action="store_true")
p.add_argument("--rec-batch-num", type=int, default=6)
a = p.parse_args()
if a.cv_threads is not None:
    cv2.setNumThreads(a.cv_threads)
e = RapidOCR(
    params={
        "EngineConfig.onnxruntime.intra_op_num_threads": a.threads,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
        "Det.limit_type": "max",
        "Det.limit_side_len": 1280,
        "Rec.rec_batch_num": a.rec_batch_num,
        "Rec.lang_type": LangRec.EN,
        "Rec.ocr_version": OCRVersion.PPOCRV5,
    }
)
e.text_det.postprocess_op.min_size = a.min_size
rows = []
cache = {}
from rapidocr.utils import get_rotate_crop_image
from rapidocr.ch_ppocr_rec import TextRecInput

for f in json.loads(Path(a.manifest).read_text()):
    im = cv2.imread(f["path"])
    started = time.perf_counter()
    group = f.get("group")
    cached = cache.get(group) if group is not None and a.reuse_boxes else None
    if cached is not None and cached[0] == im.shape:
        import numpy as np

        boxes = cached[1]
        images = [get_rotate_crop_image(im, b.copy()) for b in boxes]
        cls = e.text_cls(images)
        rec = e.text_rec(TextRecInput(img=cls.img_list, return_word_box=False))
        from types import SimpleNamespace

        keep = [i for i, v in enumerate(rec.scores) if v >= 0.5]
        r = SimpleNamespace(
            txts=tuple(rec.txts[i] for i in keep),
            scores=tuple(rec.scores[i] for i in keep),
            boxes=np.array([boxes[i] for i in keep]),
            elapse_list=[0, cls.elapse, rec.elapse],
        )
    else:
        r = e(im, use_cls=not a.no_cls, box_thresh=a.box_thresh, unclip_ratio=a.unclip)
        if r.boxes is not None and len(r.boxes):
            cache[group] = (im.shape, r.boxes.copy())
    rows.append(
        {
            **f,
            "seconds": time.perf_counter() - started,
            "stages": r.elapse_list,
            "texts": r.txts,
            "scores": r.scores,
            "boxes": None if r.boxes is None else r.boxes.tolist(),
        }
    )
Path(a.output).write_text(
    json.dumps(
        {
            "options": vars(a),
            "rows": rows,
            "seconds": sum(r["seconds"] for r in rows),
            "peakMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
        },
        indent=2,
    )
)
print(
    json.dumps(
        {
            "output": a.output,
            "seconds": sum(r["seconds"] for r in rows),
            "frames": len(rows),
        }
    )
)
