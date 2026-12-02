"""Real CPU English CTC benchmark. Runtime imports ONNX Runtime/numpy, never torch."""

import argparse
import json
import resource
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf
from alignment_normalization import spoken, tokens
from ctc_numpy import align_ctc, window_boundary_ms


def main():
    p = argparse.ArgumentParser()
    for key in ["audio", "transcript", "model", "metadata", "output"]:
        p.add_argument("--" + key, required=True)
    p.add_argument("--threads", type=int, choices=[1, 4], required=True)
    p.add_argument("--mode", choices=["global", "windows"], default="global")
    p.add_argument(
        "--anchors",
        help="Fourth-round report with raw DTW ranges; default subtitle times",
    )
    p.add_argument("--window-words", type=int, default=3)
    a = p.parse_args()
    started = time.perf_counter()
    audio, sr = sf.read(a.audio, dtype="float32")
    assert sr == 16000 and audio.ndim == 1
    doc = json.loads(Path(a.transcript).read_text())
    labels = json.loads(Path(a.metadata).read_text())["labels"]
    vocabulary = {ch: i for i, ch in enumerate(labels)}
    sentences = doc["sentences"]
    anchors = (
        json.loads(Path(a.anchors).read_text())["ranges"] if a.anchors else sentences
    )
    options = ort.SessionOptions()
    options.intra_op_num_threads = a.threads
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(a.model, options, providers=["CPUExecutionProvider"])
    load_seconds = time.perf_counter() - started
    inference_seconds = ctc_seconds = 0.0
    calls = inference_samples = 0

    def infer(lo, hi):
        nonlocal inference_seconds, calls, inference_samples
        tick = time.perf_counter()
        output = session.run(None, {"audio": audio[lo:hi][None, :]})[0][0]
        inference_seconds += time.perf_counter() - tick
        calls += 1
        inference_samples += hi - lo
        return output

    def encode(source):
        ids, owners = [], []
        for parent, word in enumerate(source):
            expanded = spoken(word)
            for norm in expanded:
                if ids:
                    ids.append(vocabulary["|"])
                    owners.append(None)
                for ch in norm.upper():
                    ids.append(vocabulary[ch])
                    owners.append(parent)
        return ids, owners

    ranges, rows = [], []
    if a.mode == "global":
        chunks = []
        for begin in range(0, len(audio), 20 * sr):
            end = min(len(audio), begin + 20 * sr)
            lo, hi = max(0, begin - sr), min(len(audio), end + sr)
            emission = infer(lo, hi)
            chunks.append(
                emission[(begin - lo) // 320 : min(len(emission), (end - lo) // 320)]
            )
        emission = np.concatenate(chunks)
        source = [
            (si, wi, word)
            for si, s in enumerate(sentences)
            for wi, word in enumerate(tokens(s["text"]))
        ]
        ids, owners = encode([w for _, _, w in source])
        tick = time.perf_counter()
        spans, _ = align_ctc(emission, ids)
        ctc_seconds += time.perf_counter() - tick
        for parent, (si, wi, word) in enumerate(source):
            matches = [spans[i] for i, owner in enumerate(owners) if owner == parent]
            rows.append(
                {
                    "sentence": si,
                    "wordIndex": wi,
                    "word": word,
                    "startMs": matches[0][0] * 20,
                    "endMs": min(doc["durationMs"], matches[-1][1] * 20),
                }
            )
        for i, s in enumerate(sentences):
            words = [w for w in rows if w["sentence"] == i]
            ranges.append(
                {
                    "startMs": words[0]["startMs"],
                    "endMs": words[-1]["endMs"],
                    "fallback": False,
                }
            )
    else:
        for si, (sentence, anchor) in enumerate(zip(sentences, anchors, strict=True)):
            source = tokens(sentence["text"])
            boundaries, errors = {}, []
            for end in [False, True]:
                at = anchor["endMs" if end else "startMs"]
                lo = max(0, round((at - 1500) * sr / 1000))
                hi = min(len(audio), round((at + 1500) * sr / 1000))
                words = source[-a.window_words :] if end else source[: a.window_words]
                try:
                    emission = infer(lo, hi)
                    ids, owners = encode(words)
                    tick = time.perf_counter()
                    spans, _value = align_ctc(emission, ids, free_context=True)
                    ctc_seconds += time.perf_counter() - tick
                    frame = spans[-1][1] if end else spans[0][0]
                    boundaries["endMs" if end else "startMs"] = min(
                        doc["durationMs"], window_boundary_ms(frame, lo)
                    )
                except ValueError as error:
                    errors.append(str(error))
            valid = not errors and boundaries["endMs"] > boundaries["startMs"]
            ranges.append(
                {
                    **(
                        boundaries
                        if valid
                        else {"startMs": anchor["startMs"], "endMs": anchor["endMs"]}
                    ),
                    "fallback": not valid,
                }
            )
            if errors:
                rows.append({"sentence": si, "errors": errors})
    assert "torch" not in sys.modules, "Runtime must not load PyTorch"
    report = {
        "engine": "English wav2vec2 ONNX CTC",
        "mode": a.mode,
        "threads": a.threads,
        "anchors": "dtw" if a.anchors else "subtitle",
        "windowWords": a.window_words,
        "modelBytes": Path(a.model).stat().st_size,
        "loadSeconds": load_seconds,
        "inferenceSeconds": inference_seconds,
        "ctcSeconds": ctc_seconds,
        "wallSeconds": time.perf_counter() - started,
        "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
        "inferenceCalls": calls,
        "inferenceAudioSeconds": inference_samples / sr,
        "torchImported": False,
        "ranges": ranges,
        "words": rows,
    }
    Path(a.output).write_text(json.dumps(report, indent=2))
    print(json.dumps({k: v for k, v in report.items() if k not in ["ranges", "words"]}))


if __name__ == "__main__":
    main()
