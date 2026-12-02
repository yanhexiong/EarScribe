"""English ONNX emissions and standard NumPy CTC alignment."""

import ctypes
import json
import math
import os
import sys
import threading
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf
from alignment_normalization import spoken
from ctc_standard import align_standard, retained_frame_range
from ctc_emissions import (
    CONTEXT_SAMPLES,
    FRAME_SAMPLES,
    MODEL_STRIDE_MS,
    SAMPLE_RATE,
    infer_windows,
    slice_emissions,
    window_ranges,
)
from vad_common import detect_speech
from inference_provider import configure_session, inference_device, provider_options, verify_session

try:
    import resource
except ImportError:
    resource = None

LABELS = [
    "-", "|", "E", "T", "A", "O", "N", "I", "H", "S", "R", "D",
    "L", "U", "M", "W", "C", "F", "G", "Y", "P", "B", "V", "K",
    "'", "X", "J", "Q", "Z",
]


def progress(label, completed=None, total=None):
    print(
        json.dumps({"progress": label, "completed": completed, "total": total}),
        flush=True,
    )


def peak_rss_mib():
    if resource is None:
        return None
    units_per_mib = 1024**2 if sys.platform == "darwin" else 1024
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / units_per_mib


def model_input(wave, input_name, normalize=None):
    if input_name not in ("input_values", "audio"):
        raise ValueError("Unsupported English CTC input name: " + input_name)
    if normalize is True or (normalize is None and input_name == "input_values"):
        return (wave - wave.mean()) / np.sqrt(wave.var() + 1e-7)
    return wave


def expected_class_count(input_name):
    if input_name == "audio":
        return len(LABELS)
    if input_name == "input_values":
        return len(LABELS) + 3
    raise ValueError("Unsupported English CTC input name: " + input_name)


def validate_emissions(emission, input_name):
    return (
        emission.ndim == 2
        and emission.shape[1] == expected_class_count(input_name)
        and np.isfinite(emission).all()
    )


def session_options(intra_threads):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = intra_threads
    opts.inter_op_num_threads = 1
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    opts.enable_mem_reuse = False
    opts.add_session_config_entry("session.disable_prepacking", "1")
    return opts


def create_emissions(request):
    device = inference_device()
    workers = int(request.get("workers", 1))
    intra_threads = int(request.get("intraThreads", 4))
    cpu_threads = int(request.get("cpuThreads", workers * intra_threads))
    if workers < 1 or intra_threads < 1 or workers * intra_threads > cpu_threads:
        raise ValueError("CTC worker 线程数超过共享 CPU 预算")
    if workers > 16 or intra_threads > 16 or cpu_threads > 32:
        raise ValueError("CTC CPU 预算超过允许上限")

    if device != "cpu":
        workers = 1
    dimension = None
    if device in ("openvino-npu", "directml"):
        import onnx
        model = onnx.load_model(request["modelPath"], load_external_data=False)
        dimension = model.graph.input[0].type.tensor_type.shape.dim[-1].dim_param
        del model
    thread_local = threading.local()
    target_diagnostics = []

    def get_session(static_size):
        if getattr(thread_local, "size", -1) != static_size:
            opts = configure_session(session_options(intra_threads), device)
            if static_size:
                opts.add_free_dimension_override_by_name(dimension, static_size)
            session = ort.InferenceSession(
                request["modelPath"],
                opts,
                providers=provider_options(device, "ctc"),
            )
            target_diagnostics.append(verify_session(session, device, "ctc"))
            input_name = session.get_inputs()[0].name
            if input_name not in ("input_values", "audio"):
                raise ValueError("Unsupported English CTC input name: " + input_name)
            thread_local.session = session
            thread_local.input_name = input_name
            thread_local.size = static_size
        return thread_local.session, thread_local.input_name

    with sf.SoundFile(request["audioPath"]) as audio:
        if audio.samplerate != SAMPLE_RATE or audio.channels != 1:
            raise ValueError("CTC requires 16 kHz mono WAV")
        count = len(audio)
    ranges = window_ranges(count)
    if not ranges:
        raise ValueError("CTC audio is empty")
    progress("载入英文 CTC 模型")
    input_names = []

    def infer_one(bounds):
        begin, end = bounds
        lo = max(0, begin - CONTEXT_SAMPLES)
        hi = min(count, end + CONTEXT_SAMPLES)
        with sf.SoundFile(request["audioPath"]) as audio:
            audio.seek(lo)
            wave = audio.read(hi - lo, dtype="float32")
        samples = len(wave)
        static_size = next((bucket for bucket in (80000, 160000, 256000, 352000) if samples <= bucket), None) if dimension else None
        session, input_name = get_session(static_size)
        input_names.append(input_name)
        wave = model_input(wave, input_name, request.get("normalizeInput"))
        if static_size and samples < static_size:
            wave = np.pad(wave, (0, static_size - samples))
        output = session.run(None, {input_name: wave[None, :]})[0][0]
        if static_size:
            output = output[:max(0, 1 + (samples - 400) // FRAME_SAMPLES)]
        first, last = retained_frame_range(begin, end, lo, len(output))
        return output[first:last].copy()

    started = time.perf_counter()

    def report_progress(completed, total):
        progress(f"英文声学推理 {completed}/{total} 个窗口", completed, total)

    emission = infer_windows(
        ranges,
        infer_one,
        workers=workers,
        progress=report_progress,
    )
    if not validate_emissions(emission, input_names[0]):
        raise ValueError("英文 CTC emissions 内容无效")
    if len(set(input_names)) != 1:
        raise ValueError("CTC windows used inconsistent model inputs")
    return emission, count, time.perf_counter() - started, input_names[0], target_diagnostics[0]


def run(request):
    tick = time.perf_counter()
    cache_dir = request.get("numbaCacheDir")
    if cache_dir:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        os.environ["NUMBA_CACHE_DIR"] = cache_dir
    if request.get("mode") == "prepareEmissions":
        emission, count, seconds, input_name, inference = create_emissions(request)
        output_path = Path(request["outputPath"])
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with output_path.open("wb") as output:
            np.savez(
                output,
                emissions=emission,
                inputName=np.asarray(input_name),
                sampleCount=np.asarray(count, dtype=np.int64),
                frameCount=np.asarray(len(emission), dtype=np.int64),
                inference=np.asarray(json.dumps(inference)),
            )
        return {
            "frameCount": len(emission),
            "sampleCount": count,
            "inputName": input_name,
            "seconds": seconds,
            "peakRssMiB": peak_rss_mib(),
            **inference,
        }

    labels = LABELS
    vocab = {s: i for i, s in enumerate(labels)}
    inference = None
    if request.get("emissionsPath"):
        progress("读取已缓存的英文声学特征")
        try:
            with np.load(request["emissionsPath"], allow_pickle=False) as cache:
                emission = cache["emissions"]
                input_name = str(cache["inputName"].item())
                sample_count = int(cache["sampleCount"].item())
                frame_count = int(cache["frameCount"].item())
                if "inference" in cache:
                    inference = json.loads(str(cache["inference"].item()))
        except Exception as error:
            raise ValueError("CTC emissions cache invalid: " + str(error)) from error
        if not validate_emissions(emission, input_name) or frame_count != len(emission):
            raise ValueError("CTC emissions cache invalid: shape or values")
        with sf.SoundFile(request["audioPath"]) as audio:
            count = len(audio)
        if count != sample_count:
            raise ValueError("CTC emissions cache invalid: sample count")
    else:
        emission, count, _, input_name, inference = create_emissions(request)
    if input_name == "input_values":
        vocab = {
            s: i for i, s in enumerate(["<pad>", "<s>", "</s>", "<unk>"] + labels[1:])
        }
    try:
        trim = getattr(ctypes.CDLL(None), "malloc_trim", None)
    except (OSError, AttributeError):
        trim = None
    if trim:
        trim(0)
    frame_offset = 0
    if request.get("emissionRangeMs"):
        emission, frame_offset = slice_emissions(emission, request["emissionRangeMs"])

    ids, owners = [], []
    for i, word in enumerate(request["words"]):
        for normalized in spoken(word["text"]):
            if ids:
                ids.append(vocab["|"])
                owners.append(None)
            for ch in normalized.upper():
                ids.append(vocab[ch])
                owners.append(i)
    if not ids:
        raise ValueError("No English words to align")
    progress("计算整轨词级时间（标准 CTC）")
    spans = align_standard(emission, ids)
    logp = emission - emission.max(axis=1, keepdims=True)
    logp -= np.log(np.exp(logp).sum(axis=1, keepdims=True))
    mapped = [[] for _ in request["words"]]
    for token, owner in enumerate(owners):
        if owner is not None:
            start, end = spans[token]
            mapped[owner].append(
                (start, end, float(logp[start:end, ids[token]].mean()))
            )
    words = []
    for word, times in zip(request["words"], mapped, strict=True):
        if not times:
            raise ValueError("Unmapped source word")
        words.append(
            {
                **word,
                "startMs": (times[0][0] + frame_offset) * MODEL_STRIDE_MS,
                "endMs": min(count / 16, (times[-1][1] + frame_offset) * MODEL_STRIDE_MS),
                "confidence": math.exp(sum(t[2] for t in times) / len(times)),
            }
        )
    vad_result = {}
    if request.get("vadModelPath"):
        progress("核验语音起音与句首")
        try:
            vad_result = {
                "vadRegions": detect_speech(
                    request["vadAudioPath"], request["vadModelPath"]
                ),
                "vadError": None,
            }
        except Exception as error:
            vad_result = {"vadRegions": None, "vadError": str(error)}
    return {
        "words": words,
        **(inference or {}),
        **vad_result,
        "seconds": time.perf_counter() - tick,
        "peakRssMiB": peak_rss_mib(),
    }


if __name__ == "__main__":
    try:
        print(json.dumps({"result": run(json.load(sys.stdin))}), flush=True)
    except Exception as error:  # noqa: BLE001 - process boundary reports failures to the worker
        print(
            json.dumps({"error": type(error).__name__ + ": " + str(error)}), flush=True
        )
        sys.exit(1)
