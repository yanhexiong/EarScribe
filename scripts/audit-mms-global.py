"""Whole-track MMS CTC: audio-only inference windows, global text alignment.

No subtitle timestamps select windows or constrain the CTC path. Adjacent audio
context is used for neural inference; the full emission sequence is aligned once.
"""

import argparse
import json
import time
from pathlib import Path

import soundfile as sf
from alignment_normalization import spoken, tokens


def main():
    parser = argparse.ArgumentParser()
    for name in ["audio", "transcript", "model", "output"]:
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args()
    audio, sr = sf.read(args.audio, dtype="float32")
    assert sr == 16000 and audio.ndim == 1
    document = json.loads(Path(args.transcript).read_text())
    started = time.perf_counter()
    import torch
    import torchaudio

    torch.set_num_threads(4)
    bundle = torchaudio.pipelines.MMS_FA
    model = bundle.get_model(
        dl_kwargs={
            "model_dir": str(Path(args.model).parent),
            "file_name": Path(args.model).name,
        }
    ).to(args.device)
    load_seconds = time.perf_counter() - started
    emissions = []
    # MMS wav2vec2 has a 320-sample stride and 400-sample receptive field.
    # One second of overlapping context removes the internal window edge.
    window, context, stride = 20 * sr, sr, 320
    with torch.inference_mode():
        for begin in range(0, len(audio), window):
            end = min(len(audio), begin + window)
            lo, hi = max(0, begin - context), min(len(audio), end + context)
            output, _ = model(
                torch.from_numpy(audio[lo:hi]).unsqueeze(0).to(args.device)
            )
            first = (begin - lo) // stride
            last = min(output.shape[1], (end - lo) // stride)
            emissions.append(output[0, first:last].cpu())
    emission = torch.cat(emissions)
    source, normalized, parents = [], [], []
    for si, sentence in enumerate(document["sentences"]):
        for wi, word in enumerate(tokens(sentence["text"])):
            parent = len(source)
            source.append({"sentence": si, "wordIndex": wi, "word": word})
            for norm in spoken(word):
                normalized.append(norm)
                parents.append(parent)
    # CPU CTC avoids the observed CUDA forced_align memory access failure.
    spans = bundle.get_aligner()(emission, bundle.get_tokenizer()(normalized))
    rows = []
    for index, source_word in enumerate(source):
        indexes = [j for j, parent in enumerate(parents) if parent == index]
        matched = [span for j in indexes for span in spans[j]]
        complete = bool(indexes) and all(spans[j] for j in indexes)
        rows.append(
            {
                **source_word,
                "normalizedTokens": [normalized[j] for j in indexes],
                "startMs": round(matched[0].start * 20) if complete else None,
                "endMs": min(round(len(audio) / 16), round(matched[-1].end * 20))
                if complete
                else None,
                "score": sum(span.score for span in matched) / len(matched)
                if complete
                else None,
            }
        )
    result = {
        "engine": "mms-global-ctc",
        "device": args.device,
        "cpuThreads": 4,
        "inferenceWindowSeconds": 20,
        "inferenceContextSeconds": 1,
        "subtitleConstrained": False,
        "emissionFrames": len(emission),
        "loadSeconds": load_seconds,
        "wallSeconds": time.perf_counter() - started,
        "words": rows,
    }
    Path(args.output).write_text(json.dumps(result, indent=2))
    print(json.dumps({k: v for k, v in result.items() if k != "words"}))


if __name__ == "__main__":
    main()
