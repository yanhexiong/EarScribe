"""Inspect a missing word before detector box filtering; public model weights only."""

import argparse
import cv2, json, numpy as np

p = argparse.ArgumentParser()
p.add_argument("--crops", required=True)
p.add_argument("--output", required=True)
p.add_argument("--timestamps", nargs="+", type=int, required=True)
p.add_argument(
    "--word-box",
    nargs=4,
    type=float,
    required=True,
    metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"),
)
a = p.parse_args()
left, upper, right, lower = a.word_box
from rapidocr import RapidOCR, LangRec, OCRVersion

cv2.setNumThreads(1)
e = RapidOCR(
    params={
        "EngineConfig.onnxruntime.intra_op_num_threads": 2,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "EngineConfig.onnxruntime.enable_cpu_mem_arena": False,
        "Rec.lang_type": LangRec.EN,
        "Rec.ocr_version": OCRVersion.PPOCRV5,
        "Det.limit_type": "max",
    }
)
rows = []
for t in a.timestamps:
    im = cv2.imread(f"{a.crops}/{t}.jpg")
    for thresh in [0.3, 0.2, 0.1]:
        e.text_det.postprocess_op.thresh = thresh
        r = e(im, box_thresh=0.3)
        rows.append(
            {"atMs": t, "thresh": thresh, "texts": r.txts, "boxes": r.boxes.tolist()}
        )
    # Public detector model output, inspect likelihood before bitmap/box filters.
    img, op = e.preprocess_img(im)
    padded, op = e._add_letterbox(img, op)
    det = e.text_det
    pre = det.get_preprocess(max(padded.shape[:2]))
    pred = det.session(pre(padded))[0, 0]
    # map original a (144..161,3..35) through resize and padding to model coordinates
    rh, rw = op["preprocess"]["ratio_h"], op["preprocess"]["ratio_w"]
    top = op["padding_1"]["top"]
    region = pred[
        int((upper / rh + top) * pred.shape[0] / padded.shape[0]) : int(
            (lower / rh + top) * pred.shape[0] / padded.shape[0]
        ),
        int(left / rw * pred.shape[1] / padded.shape[1]) : int(
            right / rw * pred.shape[1] / padded.shape[1]
        ),
    ]
    rows.append(
        {
            "atMs": t,
            "op": op,
            "originalShape": im.shape,
            "paddedShape": padded.shape,
            "predShape": pred.shape,
            "aMaxProbability": float(region.max()),
            "aMeanProbability": float(region.mean()),
        }
    )
json.dump(rows, open(a.output, "w"), indent=2)
