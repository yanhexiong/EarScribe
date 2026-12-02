"""Isolated CPU OCR ablations on frozen public reference crops, without model APIs."""

import argparse, json, re, time, resource
from pathlib import Path
import cv2
from rapidocr import RapidOCR, LangRec, OCRVersion, ModelType

p = argparse.ArgumentParser()
p.add_argument("--profile", required=True)
p.add_argument("--output", required=True)
p.add_argument("--main-crops", default="/tmp/listening-acceptance-round4/english-crops")
p.add_argument(
    "--holdout-crops", default="/tmp/listening-acceptance-round3/holdout-english-crops"
)
a = p.parse_args()
profiles = {
    "baseline": {},
    "cpu-noarena": {"noarena": True},
    "scale15": {"scale": 1.5},
    "scale2": {"scale": 2},
    "detect03": {"box": 0.3, "unclip": 1.8},
    "detect02": {"box": 0.2, "unclip": 2},
    "upper80": {"crop": 0.8},
    "scale15-detect03": {"scale": 1.5, "box": 0.3, "unclip": 1.8},
    "server": {"server": True},
}
cfg = profiles[a.profile]
scale = cfg.get("scale", 1)
params = {
    "EngineConfig.onnxruntime.intra_op_num_threads": 2,
    "EngineConfig.onnxruntime.inter_op_num_threads": 2,
    "Det.limit_type": "max",
    "Det.limit_side_len": int(1280 * scale),
    "Rec.lang_type": LangRec.EN,
    "Rec.ocr_version": OCRVersion.PPOCRV5,
}
if cfg.get("noarena"):
    params["EngineConfig.onnxruntime.enable_cpu_mem_arena"] = False
if "box" in cfg:
    params.update({"Det.box_thresh": cfg["box"], "Det.unclip_ratio": cfg["unclip"]})
if cfg.get("server"):
    params.update({"Rec.lang_type": LangRec.CH, "Rec.model_type": ModelType.SERVER})
t = time.perf_counter()
engine = RapidOCR(params=params)
startup = time.perf_counter() - t
rows = []


def words(t):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", t.lower().replace("’", "'"))


def edits(ref, hyp):
    d = [[(j, 0, 0, j) for j in range(len(hyp) + 1)]]
    for i in range(1, len(ref) + 1):
        row = [(i, 0, i, 0)]
        for j in range(1, len(hyp) + 1):
            prev = d[i - 1][j - 1]
            sub = (
                prev[0] + (ref[i - 1] != hyp[j - 1]),
                prev[1] + (ref[i - 1] != hyp[j - 1]),
                prev[2],
                prev[3],
            )
            prev = d[i - 1][j]
            delete = (prev[0] + 1, prev[1], prev[2] + 1, prev[3])
            prev = row[j - 1]
            insert = (prev[0] + 1, prev[1], prev[2], prev[3] + 1)
            row.append(min([sub, delete, insert], key=lambda v: v[0]))
        d.append(row)
    return d[-1][-1]


for name, bv, crops in [
    (
        "holdout",
        "BV1M5miBiEQd",
        a.holdout_crops,
    ),
    ("main", "BV1ceYR65ERT", a.main_crops),
]:
    samples = json.loads(Path("scripts/fixtures/" + bv + "-ocr.json").read_text())
    if name == "main":
        samples.append(
            {
                "second": 51.75,
                "reference": "a decent 1080p class GPU with support for hardware ray tracing,",
                "diagnostic": True,
            }
        )
    for sample in samples:
        path = Path(crops) / (str(round(sample["second"] * 1000)) + ".jpg")
        im = cv2.imread(str(path))
        assert im is not None, path
        t = time.perf_counter()
        if "crop" in cfg:
            im = im[: round(im.shape[0] * cfg["crop"])]
        if scale != 1:
            im = cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        result = engine(im)
        lines = (
            []
            if result.txts is None
            else [
                {"text": t, "confidence": float(c), "box": b.tolist()}
                for t, c, b in zip(result.txts, result.scores, result.boxes)
            ]
        )
        lines.sort(
            key=lambda x: (min(p[1] for p in x["box"]), min(p[0] for p in x["box"]))
        )
        text = " ".join(
            x["text"]
            for x in lines
            if re.search("[A-Za-z]", x["text"])
            and not re.search("[\u3400-\u9fff]", x["text"])
        )
        rows.append(
            {
                **sample,
                "video": name,
                "hypothesis": text,
                "seconds": time.perf_counter() - t,
                "lines": lines,
                "editCounts": edits(words(sample["reference"]), words(text)),
            }
        )
summaries = {}
for name in ["main", "holdout"]:
    allrows = [r for r in rows if r["video"] == name and not r.get("diagnostic")]
    cap = [r for r in allrows if r["reference"]]
    blank = [r for r in allrows if not r["reference"]]
    wc = sum(len(words(r["reference"])) for r in cap)
    summaries[name] = {
        "referenceWords": wc,
        "wordErrors": sum(r["editCounts"][0] for r in cap),
        "deletions": sum(r["editCounts"][2] for r in cap),
        "wer": sum(r["editCounts"][0] for r in cap) / wc,
        "exact": sum(words(r["reference"]) == words(r["hypothesis"]) for r in cap),
        "falsePositiveBlank": sum(bool(words(r["hypothesis"])) for r in blank),
        "seconds": sum(r["seconds"] for r in allrows),
    }
report = {
    "profile": a.profile,
    "startupSeconds": startup,
    "peakMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
    "summaries": summaries,
    "rows": rows,
}
Path(a.output).write_text(json.dumps(report, indent=2))
print(json.dumps({k: v for k, v in report.items() if k != "rows"}))
