"""CTranslate2 and OpenVINO GenAI JSON Lines worker."""

import json
import math
import os
import sys
import time
from pathlib import Path
from inference_provider import diagnostics, inference_device, prepare_provider


def transcribe(model_dir, audio_path, model_id, language, request_id, emit):
    device = inference_device()
    if device.startswith("openvino-"):
        return transcribe_openvino(model_dir, audio_path, model_id, language, request_id, emit, device)
    if device not in ("cpu", "cuda"):
        raise RuntimeError("Unsupported CTranslate2 device: " + device)
    prepare_provider(device)
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise RuntimeError("本地语音环境未安装 faster-whisper，请在设置中安装本地推理环境。") from error

    threads = int(os.environ.get("LISTENING_OCR_CPU_THREADS", "1"))
    if threads < 1:
        raise RuntimeError("本地语音线程预算无效。")
    emit({"id": request_id, "event": "progress", "stage": "loading"})
    model_started = time.perf_counter()
    model = WhisperModel(
        model_dir,
        device=device,
        compute_type="float16" if device == "cuda" else "int8",
        cpu_threads=threads,
        num_workers=1,
        local_files_only=True,
    )
    model_load_ms = int(round((time.perf_counter() - model_started) * 1000))
    emit({"id": request_id, "event": "progress", "stage": "model_loaded", "elapsedMs": model_load_ms})

    inference_started = time.perf_counter()
    segments, info = model.transcribe(
        audio_path,
        language=None if language == "auto" else language,
        task="transcribe",
        beam_size=5,
        word_timestamps=True,
        vad_filter=False,
    )
    duration_ms = max(0, int(round(float(info.duration or 0) * 1000)))
    words = []
    transcript_segments = []
    reported_ms = 0
    for segment in segments:
        segment_text = str(segment.text).strip()
        if segment_text and math.isfinite(float(segment.start)) and math.isfinite(float(segment.end)):
            start_ms = max(0, int(round(float(segment.start) * 1000)))
            end_ms = max(start_ms, int(round(float(segment.end) * 1000)))
            if end_ms > start_ms:
                transcript_segments.append(
                    {"text": segment_text, "startMs": start_ms, "endMs": end_ms}
                )
        for word_index, word in enumerate(segment.words or [], start=1):
            text = str(word.word).strip()
            try:
                start = float(word.start)
                end = float(word.end)
                probability = float(word.probability) if word.probability is not None else None
            except (TypeError, ValueError) as error:
                raise RuntimeError(f"第 {word_index} 个识别词的时间戳无效，请重试识别。") from error
            if not text:
                raise RuntimeError(f"第 {word_index} 个识别词没有文字内容，请重试识别。")
            if not math.isfinite(start) or not math.isfinite(end):
                raise RuntimeError(f"第 {word_index} 个识别词的时间戳不是有限数值，请重试识别。")
            if end < start:
                raise RuntimeError(f"第 {word_index} 个识别词的结束时间早于开始时间，请重试识别。")
            if probability is not None and not math.isfinite(probability):
                probability = None
            start_ms = max(0, int(round(start * 1000)))
            end_ms = max(start_ms + 1, int(round(end * 1000)))
            words.append(
                {"text": text, "startMs": start_ms, "endMs": end_ms, "confidence": probability}
            )
        if duration_ms:
            processed_ms = max(0, min(duration_ms, int(round(float(segment.end) * 1000))))
            if processed_ms > reported_ms:
                reported_ms = processed_ms
                emit(
                    {
                        "id": request_id,
                        "event": "progress",
                        "stage": "transcribing",
                        "completedMs": processed_ms,
                        "totalMs": duration_ms,
                    }
                )

    if not words:
        raise RuntimeError("没有识别到可用词级时间戳，请检查音频范围后重试。")
    text = "\n\n".join(segment["text"] for segment in transcript_segments)
    if not text.strip():
        text = " ".join(word["text"] for word in words)
    return {
        "id": request_id,
        "model": model_id,
        "language": info.language,
        "durationMs": duration_ms,
        "modelLoadMs": model_load_ms,
        "inferenceMs": int(round((time.perf_counter() - inference_started) * 1000)),
        "text": text,
        "segments": transcript_segments,
        "words": words,
        **diagnostics(device, "CTranslate2", "CPU" if device == "cpu" else "CUDA"),
    }


def transcribe_openvino(model_dir, audio_path, model_id, language, request_id, emit, device):
    import soundfile as sf
    import openvino as ov
    import openvino_genai as genai

    target = device.split("-", 1)[1].upper()
    core = ov.Core()
    if target == "GPU":
        intel_gpu = next((value for value in core.available_devices if value.startswith("GPU")
                          and "intel" in core.get_property(value, "FULL_DEVICE_NAME").lower()), None)
        if not intel_gpu:
            raise RuntimeError("OpenVINO could not find an Intel GPU")
        target = intel_gpu
    name = core.get_property(target, "FULL_DEVICE_NAME")
    wave, rate = sf.read(audio_path, dtype="float32")
    if rate != 16000 or wave.ndim != 1:
        from faster_whisper.audio import decode_audio
        wave = decode_audio(audio_path, sampling_rate=16000)
        rate = 16000
    duration = int(round(len(wave) * 1000 / rate))
    emit({"id": request_id, "event": "progress", "stage": "loading"})
    started = time.perf_counter()
    cache = os.environ.get("LISTENING_INFERENCE_CACHE")
    properties = {"word_timestamps": True}
    if cache:
        path = Path(cache) / "whisper" / device / model_id
        path.mkdir(parents=True, exist_ok=True)
        properties["CACHE_DIR"] = str(path)
    model = genai.WhisperPipeline(model_dir, target, **properties)
    load_ms = int(round((time.perf_counter() - started) * 1000))
    emit({"id": request_id, "event": "progress", "stage": "model_loaded", "elapsedMs": load_ms})
    started = time.perf_counter()
    args = {"return_timestamps": True, "word_timestamps": True}
    if model_id != "small.en" and language != "auto":
        args["language"] = language
    result = model.generate(wave.tolist(), **args)
    words = []
    segments = []
    for collection, source, attribute in ((words, result.words, "word"), (segments, result.chunks, "text")):
        for item in source:
            text = getattr(item, attribute).strip()
            if not text or not math.isfinite(item.start_ts):
                continue
            start = min(max(0, duration - 1), max(0, round(item.start_ts * 1000)))
            end = min(duration, max(start + 1, round(item.end_ts * 1000))) if math.isfinite(item.end_ts) else duration
            if end <= start:
                continue
            row = {"text": text, "startMs": start, "endMs": end}
            if attribute == "word":
                row["confidence"] = None
            collection.append(row)
    if not words:
        raise RuntimeError("OpenVINO Whisper produced no word timestamps")
    return {
        "id": request_id, "model": model_id, "language": str(result.language or language).removeprefix("<|").removesuffix("|>"),
        "durationMs": duration, "modelLoadMs": load_ms,
        "inferenceMs": int(round((time.perf_counter() - started) * 1000)),
        "text": "\n\n".join(item["text"] for item in segments) or " ".join(result.texts).strip(),
        "segments": segments, "words": words, **diagnostics(device, "OpenVINO GenAI", name),
    }


def handle_request(request, emit):
    request_id = request.get("id")
    model_dir = request.get("modelDir")
    audio_path = request.get("audioPath")
    model_id = request.get("modelId")
    language = request.get("language", "en")
    if not isinstance(request_id, str) or not request_id:
        raise RuntimeError("语音识别请求缺少编号。")
    if model_id not in ("small.en", "large-v3-turbo"):
        raise RuntimeError("不支持的本地语音模型。")
    if language not in ("en", "zh", "auto"):
        raise RuntimeError("不支持的语音识别语言。")
    if not isinstance(model_dir, str) or not os.path.isdir(model_dir):
        raise RuntimeError("本地模型文件目录不存在，请在设置中下载模型。")
    if not isinstance(audio_path, str) or not os.path.isfile(audio_path):
        raise RuntimeError("待识别的本地音频文件不存在。")
    return transcribe(model_dir, audio_path, model_id, language, request_id, emit)


def main():
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            result = handle_request(request, lambda event: print(json.dumps(event, ensure_ascii=False), flush=True))
            print(json.dumps(result, ensure_ascii=False), flush=True)
        except Exception as error:
            request_id = request.get("id") if isinstance(request, dict) else None
            message = str(error).strip() or "本地语音识别失败。"
            if not any("\u4e00" <= character <= "\u9fff" for character in message):
                message = "本地语音识别失败，请确认模型文件完整、音频可以播放后重试。"
            print(json.dumps({"id": request_id, "error": message, "deviceFailure": type(error).__name__}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
