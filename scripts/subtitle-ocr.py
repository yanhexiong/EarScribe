"""Persistent RapidOCR adapter: English PP-OCRv5 first; optional separate Chinese pass."""

import json
import os
import re
import sys
import importlib.util
import time
import traceback
from pathlib import Path

try:
    import resource
except ImportError:
    resource = None
from subtitle_ocr_pool import (
    configured_cpu_budget,
    partition_paths,
    ResizableProcessPool,
    worker_layout,
)

_spec = importlib.util.spec_from_file_location(
    "subtitle_preprocess", Path(__file__).with_name("subtitle-image-preprocess.py")
)
_preprocess = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_preprocess)
from contextlib import redirect_stdout

device = os.environ.get("LISTENING_INFERENCE_DEVICE", os.environ.get("LISTENING_OCR_DEVICE", "cpu"))
# cuDNN sublibraries must come from the same installation as libcudnn itself.
# Linux resolves dlopen search paths at process start; isolate pip GPU libs from system cuDNN.
if (
    device == "cuda"
    and sys.platform.startswith("linux")
    and not os.environ.get("LISTENING_OCR_CUDA_LIBS_READY")
):
    import site
    from pathlib import Path

    libs = [
        str(path)
        for root in site.getsitepackages()
        for path in Path(root).glob("nvidia/*/lib")
    ]
    if libs:
        os.environ["LD_LIBRARY_PATH"] = ":".join(
            libs
            + (
                [os.environ["LD_LIBRARY_PATH"]]
                if os.environ.get("LD_LIBRARY_PATH")
                else []
            )
        )
        os.environ["LISTENING_OCR_CUDA_LIBS_READY"] = "1"
        os.execv(sys.executable, [sys.executable, *sys.argv])
startup_error = None
cpu_budget = configured_cpu_budget(os.environ.get("LISTENING_OCR_CPU_THREADS"), os.cpu_count())
worker_count, cpu_threads = worker_layout(
    cpu_budget, os.environ.get("LISTENING_OCR_WORKERS")
)
bilingual_engine = False
profile = {}
worker_engines = None
ocr_pool = None
shared = {}
worker_model_init_seconds = 0
worker_model_init_reported = False


def finish_request_profile(profile, started_at):
    profile["wallSeconds"] = max(0, time.perf_counter() - started_at)
    return profile


class TimedImageLoader:
    def __init__(self, loader):
        self.loader = loader
        self.elapsed_seconds = 0.0

    def __call__(self, image):
        started = time.perf_counter()
        try:
            return self.loader(image)
        finally:
            self.elapsed_seconds += time.perf_counter() - started


def create_worker_engines():
    from rapidocr import RapidOCR, LangRec, OCRVersion
    from inference_provider import configure_session, provider_options
    if device != "cpu":
        from rapidocr.inference_engine.onnxruntime.main import OrtInferSession, ProviderConfig
        base_opts = getattr(OrtInferSession, "_listening_base_opts", OrtInferSession._init_sess_opts)
        OrtInferSession._listening_base_opts = staticmethod(base_opts)
        OrtInferSession._init_sess_opts = staticmethod(
            lambda cfg: configure_session(base_opts(cfg), device)
        )
        ProviderConfig.get_ep_list = lambda _self: provider_options(device, "ocr")

    model_dir = os.environ.get("LISTENING_OCR_MODEL_DIR")
    if model_dir:
        # RapidOCR 3.4.1 predates Global.model_root_dir. Keep the pinned download
        # and checksum logic, but redirect its ONNX models, dictionaries and fonts.
        from rapidocr.inference_engine.onnxruntime.main import OrtInferSession
        from rapidocr.ch_ppocr_rec import main as rec
        from rapidocr.utils import vis_res

        root = Path(model_dir)
        OrtInferSession.DEFAULT_MODEL_PATH = root
        rec.DEFAULT_MODEL_PATH = root
        rec.DEFAULT_DICT_PATH = root / rec.DEFAULT_DICT_PATH.name
        vis_res.DEFAULT_FONT_DIR = root
        vis_res.DEFAULT_FONT_PATH = root / vis_res.DEFAULT_FONT_PATH.name

    if os.environ.get("LISTENING_OCR_VERIFY_ONLY") == "1" or (
        os.environ.get("LISTENING_DESKTOP") == "1" and "--prepare-models" not in sys.argv
    ):
        import requests

        def offline_request(*_args, **_kwargs):
            raise RuntimeError("字幕 OCR 模型尚未就绪，请在「扩展组件与本地依赖」下载。")

        requests.sessions.Session.request = offline_request

    english_engine = RapidOCR(
        params={
            **shared,
            "Rec.lang_type": LangRec.EN,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
        }
    )
    verify_device(english_engine)
    chinese_engine = RapidOCR(params=shared) if bilingual_engine else None
    if chinese_engine is not None:
        verify_device(chinese_engine)
    if os.environ.get("LISTENING_OCR_PROFILE_DETAIL") == "1":
        for engine in (english_engine, chinese_engine):
            if engine is not None:
                loader = TimedImageLoader(engine.load_img)
                engine.load_img = loader
                engine._listening_timed_loader = loader
    if device == "cpu" and bilingual_engine and os.environ.get("LISTENING_OCR_SHARE_DETECTION") != "0":
        import numpy as np
        from omegaconf import OmegaConf
        from rapidocr.ch_ppocr_det.utils import TextDetOutput
        from subtitle_ocr_box_reuse import DetectionBoxCache, ReuseTextDetector

        detector_configs = [
            OmegaConf.to_container(engine.cfg.Det, resolve=True, enum_to_str=True)
            for engine in (english_engine, chinese_engine)
        ]
        if detector_configs[0] == detector_configs[1]:
            cache = DetectionBoxCache(np, TextDetOutput)
            for engine in (english_engine, chinese_engine):
                if engine is not None:
                    engine.text_det = ReuseTextDetector(engine.text_det, cache)
    return english_engine, chinese_engine


def initialize_ocr_worker():
    global worker_engines, worker_model_init_seconds, worker_model_init_reported
    started = time.perf_counter()
    worker_engines = create_worker_engines()
    worker_model_init_seconds = time.perf_counter() - started
    worker_model_init_reported = False


def empty_request_profile():
    profile = dict(
        images=0,
        totalSeconds=0,
        detectionSeconds=0,
        classificationSeconds=0,
        recognitionSeconds=0,
        frames=0,
        detectionFrames=0,
        detectorInferenceCalls=0,
        detectorBoxReuseHits=0,
        workerModelInitSeconds=0,
    )
    if os.environ.get("LISTENING_OCR_PROFILE_DETAIL") == "1":
        profile.update(
            adapterOverheadSeconds=0,
            imageLoadSeconds=0,
            resultParsingSeconds=0,
            bilingualMergeSeconds=0,
            workerWallSeconds=0,
            workerUserSeconds=0,
            workerSystemSeconds=0,
            workerVoluntaryContextSwitches=0,
            workerInvoluntaryContextSwitches=0,
        )
    return profile


def verify_device(engine):
    if device != "cpu":
        from inference_provider import verify_session
        for component in (engine.text_det, engine.text_cls, engine.text_rec):
            verify_session(component.session.session, device, "ocr")


try:
    with redirect_stdout(sys.stderr):
        from rapidocr import RapidOCR, LangRec, OCRVersion
        import cv2
        from importlib.metadata import version as package_version

        # rapidocr 3.4.1 builds a result visualiser on every call and re-parses its font YAML
        # through OmegaConf each time (~90 ms per subtitle crop, about a third of OCR time). This
        # adapter never draws results, so defer that work until a visualiser is actually used.
        if package_version("rapidocr") == "3.4.1":
            from rapidocr.utils import vis_res

            def _lazy_visualiser(self, text_score=0.5, lang_type=None, font_path=None):
                self.logger = vis_res.logger
                self.text_score = text_score
                self._lazy_font = (lang_type, font_path)

            def _font_cfg(self):
                if "font_cfg" not in self.__dict__:
                    self.__dict__["font_cfg"] = vis_res.OmegaConf.load(
                        vis_res.FONT_YAML_PATH
                    ).fonts
                return self.__dict__["font_cfg"]

            def _font_path(self):
                if "font_path" not in self.__dict__:
                    lang_type, font_path = self._lazy_font
                    self.__dict__["font_path"] = self.get_font_path(font_path, lang_type)
                return self.__dict__["font_path"]

            def _load_img(self):
                if "load_img" not in self.__dict__:
                    self.__dict__["load_img"] = vis_res.LoadImage()
                return self.__dict__["load_img"]

            vis_res.VisRes.__init__ = _lazy_visualiser
            vis_res.VisRes.font_cfg = property(_font_cfg)
            vis_res.VisRes.font_path = property(_font_path)
            vis_res.VisRes.load_img = property(_load_img)

        cv2.setNumThreads(1)
        if device not in ("cpu", "cuda", "directml", "openvino-gpu", "openvino-npu"):
            raise ValueError("Unsupported subtitle OCR device: " + device)
        bilingual_engine = os.environ.get("LISTENING_OCR_BILINGUAL") == "1"
        configured_workers, configured_threads = worker_layout(
            cpu_budget, os.environ.get("LISTENING_OCR_WORKERS")
        )
        worker_count = configured_workers if device == "cpu" else 1
        cpu_threads = configured_threads
        shared = {
            "EngineConfig.onnxruntime.intra_op_num_threads": cpu_threads,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            # Dynamic subtitle widths otherwise retain large CPU arena allocations.
            "EngineConfig.onnxruntime.enable_cpu_mem_arena": device != "cpu",
            "Det.limit_type": "max",
            "Det.limit_side_len": 1280,
        }
except Exception as error:
    startup_error = str(error)


def recognize(engine, path, refine=False, supplemental=False, word_spans=False, request_profile=None):
    if supplemental:
        import cv2

        image = cv2.imread(path)
        if image is None:
            raise ValueError("Cannot read subtitle crop")
        path = image[: round(image.shape[0] * 0.8)]
    if refine:
        import cv2

        image = cv2.imread(path)
        if image is None:
            raise ValueError("Cannot read subtitle crop")
        path = _preprocess.english_subtitle_strip(image)
    started = time.perf_counter()
    timed_loader = getattr(engine, "_listening_timed_loader", None)
    image_load_before = timed_loader.elapsed_seconds if timed_loader is not None else 0
    result = engine(path, return_word_box=supplemental or word_spans)
    elapsed = time.perf_counter() - started
    stages = result.elapse_list or [0, 0, 0]
    if request_profile is None:
        raise ValueError("OCR recognition profile is required")
    for key, value in zip(
        ("detectionSeconds", "classificationSeconds", "recognitionSeconds"), stages
    ):
        request_profile[key] += float(value or 0)
    if "adapterOverheadSeconds" in request_profile:
        request_profile["adapterOverheadSeconds"] += max(
            0, elapsed - sum(float(value or 0) for value in stages)
        )
    request_profile["totalSeconds"] += elapsed
    request_profile["images"] += 1
    if timed_loader is not None:
        request_profile["imageLoadSeconds"] += timed_loader.elapsed_seconds - image_load_before
    parse_started = time.perf_counter()
    if supplemental:
        words = []

        def collect(value):
            if (
                isinstance(value, (list, tuple))
                and len(value) == 3
                and isinstance(value[0], str)
            ):
                text, score, box = value
                if box is not None:
                    polygon = box.tolist() if hasattr(box, "tolist") else box
                    words.append(
                        dict(
                            text=text,
                            confidence=float(score),
                            box=polygon,
                            y=min(p[1] for p in polygon),
                        )
                    )
            elif isinstance(value, (list, tuple)):
                for item in value:
                    collect(item)

        collect(result.word_results)
        lines = words
    else:
        lines = lines_from_result(result, word_spans)
    if "resultParsingSeconds" in request_profile:
        request_profile["resultParsingSeconds"] += time.perf_counter() - parse_started
    return lines


def lines_from_result(result, word_spans=False):
    if not result.txts:
        return []
    spans = list(result.word_results or []) if word_spans else []
    lines = []
    for index, (text, score, box) in enumerate(
        zip(result.txts, result.scores, result.boxes)
    ):
        line = {
            "text": text,
            "confidence": float(score),
            "box": box.tolist(),
            "y": float(min(p[1] for p in box)),
        }
        # Horizontal word extents let cleanup trim background glued to a centered caption.
        if index < len(spans):
            words = [
                [w[0], float(min(p[0] for p in w[2])), float(max(p[0] for p in w[2]))]
                for w in spans[index]
                if len(w) == 3 and w[2] is not None
            ]
            if " ".join(w[0] for w in words) == " ".join(text.split()):
                line["words"] = words
        lines.append(line)
    return lines


def bounds(line):
    box = line["box"]
    return (
        min(p[0] for p in box),
        min(p[1] for p in box),
        max(p[0] for p in box),
        max(p[1] for p in box),
    )


def same_line(a, b):
    ax, ay, ar, ab = bounds(a)
    bx, by, br, bb = bounds(b)
    intersection = max(0, min(ar, br) - max(ax, bx)) * max(0, min(ab, bb) - max(ay, by))
    return (
        intersection / max(1, min((ar - ax) * (ab - ay), (br - bx) * (bb - by))) > 0.6
    )


def recognize_request(request, engines, request_profile):
    path = request["path"]
    supplemental = request.get("supplementalCrop", False)
    english_engine, chinese_engine = engines
    lines = recognize(
        english_engine,
        path,
        request.get("refineEnglishCrop", False),
        supplemental,
        not supplemental,
        request_profile,
    )
    if not request.get("bilingual"):
        return lines
    if chinese_engine is None:
        raise RuntimeError("本地 OCR 未配置中文识别模型")
    translations = [
        line
        for line in recognize(chinese_engine, path, False, False, False, request_profile)
        if re.search(r"[\u3400-\u9fff]", line["text"])
    ]
    # English never comes from the Chinese recognizer; suppress EN guesses on Chinese boxes.
    merge_started = time.perf_counter()
    lines = [line for line in lines if not any(same_line(line, zh) for zh in translations)]
    result = lines + translations
    if "bilingualMergeSeconds" in request_profile:
        request_profile["bilingualMergeSeconds"] += time.perf_counter() - merge_started
    return result


def recognize_batch_in_worker(payload):
    global worker_model_init_reported
    worker_started = time.perf_counter()
    worker_usage_before = resource.getrusage(resource.RUSAGE_SELF) if resource else None
    paths, request = payload
    if worker_engines is None:
        raise RuntimeError("本地 OCR worker 尚未初始化")
    request_profile = empty_request_profile()
    detectors = [
        engine.text_det
        for engine in worker_engines
        if engine is not None and hasattr(engine.text_det, "reuses")
    ]
    detector_calls_before = sum(detector.calls for detector in detectors)
    detector_reuses_before = sum(detector.reuses for detector in detectors)
    if not worker_model_init_reported:
        request_profile["workerModelInitSeconds"] = worker_model_init_seconds
        worker_model_init_reported = True
    lines = [
        recognize_request({**request, "path": path}, worker_engines, request_profile)
        for path in paths
    ]
    request_profile["frames"] += len(paths)
    if detectors:
        inference_calls = sum(detector.calls for detector in detectors) - detector_calls_before
        reuse_hits = sum(detector.reuses for detector in detectors) - detector_reuses_before
        request_profile["detectorInferenceCalls"] += inference_calls
        request_profile["detectorBoxReuseHits"] += reuse_hits
        request_profile["detectionFrames"] += inference_calls
    else:
        request_profile["detectionFrames"] += len(paths) * (
            1 if request.get("supplementalCrop") else (2 if request.get("bilingual") else 1)
        )
    if not request.get("supplementalCrop"):
        for frame_lines in lines:
            frame_lines.sort(key=lambda item: item["y"])
    if "workerWallSeconds" in request_profile:
        usage_after = resource.getrusage(resource.RUSAGE_SELF) if resource else None
        request_profile["workerWallSeconds"] += time.perf_counter() - worker_started
        if worker_usage_before and usage_after:
            request_profile["workerUserSeconds"] += (
                usage_after.ru_utime - worker_usage_before.ru_utime
            )
            request_profile["workerSystemSeconds"] += (
                usage_after.ru_stime - worker_usage_before.ru_stime
            )
            request_profile["workerVoluntaryContextSwitches"] += (
                usage_after.ru_nvcsw - worker_usage_before.ru_nvcsw
            )
            request_profile["workerInvoluntaryContextSwitches"] += (
                usage_after.ru_nivcsw - worker_usage_before.ru_nivcsw
            )
    return lines, request_profile


def main():
    global profile, ocr_pool
    ocr_pool = ResizableProcessPool(worker_count, initializer=initialize_ocr_worker)
    try:
        for raw in sys.stdin:
            request = {}
            try:
                request = json.loads(raw)
                request_started = time.perf_counter()
                profile = {
                    **empty_request_profile(),
                    "cpuThreads": cpu_threads,
                    "cpuBudget": cpu_budget,
                    "workerCount": 0,
                    "workerLimit": worker_count,
                    "intraThreads": cpu_threads,
                    "wallSeconds": 0,
                }
                if startup_error:
                    raise RuntimeError(startup_error)
                paths = request.get("paths")
                if paths is None:
                    paths = [request["path"]]
                if not isinstance(paths, list) or not paths or not all(
                    isinstance(path, str) for path in paths
                ):
                    raise ValueError("Invalid image batch")

                path_chunks = partition_paths(paths, worker_count)
                with redirect_stdout(sys.stderr):
                    results = ocr_pool.map(
                        recognize_batch_in_worker,
                        [(chunk, request) for chunk in path_chunks],
                        len(path_chunks),
                    )
                profile["workerCount"] = len(path_chunks)
                lines = [frame for result, _ in results for frame in result]
                for _, frame_profile in results:
                    for key in (
                        "images",
                        "totalSeconds",
                        "detectionSeconds",
                        "classificationSeconds",
                        "recognitionSeconds",
                        "frames",
                        "detectionFrames",
                        "detectorInferenceCalls",
                        "detectorBoxReuseHits",
                        "adapterOverheadSeconds",
                        "imageLoadSeconds",
                        "resultParsingSeconds",
                        "bilingualMergeSeconds",
                        "workerWallSeconds",
                        "workerUserSeconds",
                        "workerSystemSeconds",
                        "workerVoluntaryContextSwitches",
                        "workerInvoluntaryContextSwitches",
                    ):
                        if key in profile:
                            profile[key] += frame_profile.get(key, 0)
                    profile["workerModelInitSeconds"] = max(
                        profile["workerModelInitSeconds"],
                        frame_profile["workerModelInitSeconds"],
                    )
                if not request.get("supplementalCrop"):
                    for frame_lines in lines:
                        frame_lines.sort(key=lambda item: item["y"])
                profile = finish_request_profile(profile, request_started)
                from inference_provider import diagnostics, provider_options
                selected = provider_options(device, "ocr")[0]
                provider = selected if isinstance(selected, str) else selected[0]
                print(
                    json.dumps(
                        {"id": request["id"], "lines": lines, "profile": profile,
                         **diagnostics(device, provider, "CPU" if device == "cpu" else None)},
                        ensure_ascii=False,
                    ),
                    flush=True,
                )
            except Exception as error:
                traceback.print_exc(file=sys.stderr)
                print(json.dumps({"id": request.get("id"), "error": str(error)}), flush=True)
    finally:
        if ocr_pool is not None:
            ocr_pool.close()
            ocr_pool = None


if __name__ == "__main__":
    if "--prepare-models" in sys.argv:
        if startup_error:
            raise RuntimeError(startup_error)
        bilingual_engine = True
        with redirect_stdout(sys.stderr):
            create_worker_engines()
        print("ready")
    else:
        main()
