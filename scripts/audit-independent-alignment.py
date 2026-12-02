"""Known-transcript acoustic timing audit; local models only, no API. Pin torch/torchaudio 2.8.
Run each engine separately so timings and GPU memory use are attributable.
"""

import argparse
import difflib
import json
import time
from pathlib import Path

import soundfile as sf
from alignment_normalization import spoken, tokens


def context_window(sentences, targets, duration_seconds, context_seconds=3):
    """Include the preceding transcript, not just silent/audio padding."""
    if context_seconds < 2:
        raise ValueError("At least two seconds of preceding context are required")
    first = targets[0]
    wanted = sentences[first]["startMs"] - context_seconds * 1000
    while first > 0 and sentences[first]["startMs"] > wanted:
        first -= 1
    last = min(len(sentences) - 1, targets[-1] + 1)
    begin = max(0, sentences[first]["startMs"] / 1000 - context_seconds)
    end = min(duration_seconds, sentences[last]["endMs"] / 1000 + context_seconds)
    return list(range(first, last + 1)), begin, end


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--audio", required=True)
    p.add_argument("--transcript", required=True)
    p.add_argument("--engine", choices=["whisper", "mms"], required=True)
    p.add_argument("--model", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--device", default="cpu")
    p.add_argument("--compute-type")
    p.add_argument("--refine", action="store_true")
    p.add_argument("--suppress-silence", action="store_true")
    p.add_argument("--limit", type=int)
    p.add_argument("--chunk-seconds", type=float, default=20)
    p.add_argument("--context-seconds", type=float, default=3)
    args = p.parse_args()
    if args.context_seconds < 2:
        p.error("--context-seconds must be at least 2")
    args.compute_type = args.compute_type or (
        "int8" if args.device == "cpu" else "float16"
    )
    audio, sr = sf.read(args.audio, dtype="float32")
    assert sr == 16000 and audio.ndim == 1
    document = json.loads(Path(args.transcript).read_text())
    sentences = document["sentences"][: args.limit]
    started = time.perf_counter()
    import torch

    torch.set_num_threads(4)
    if args.engine == "mms":
        import torchaudio

        bundle = torchaudio.pipelines.MMS_FA
        model = bundle.get_model(
            dl_kwargs={
                "model_dir": str(Path(args.model).parent),
                "file_name": Path(args.model).name,
            }
        ).to(args.device)
        tokenizer = bundle.get_tokenizer()
        aligner = bundle.get_aligner()
    else:
        import stable_whisper

        device, index = (
            (args.device.split(":") + [0])[:2]
            if ":" in args.device
            else (args.device, 0)
        )
        model = stable_whisper.load_faster_whisper(
            args.model,
            device=device,
            device_index=int(index),
            compute_type=args.compute_type,
            cpu_threads=4,
        )
    load_seconds = time.perf_counter() - started
    groups = []
    group = []
    for i, s in enumerate(sentences):
        if (
            group
            and (s["endMs"] - sentences[group[0]]["startMs"]) / 1000
            > args.chunk_seconds
        ):
            groups.append(group)
            group = []
        group.append(i)
    if group:
        groups.append(group)
    rows = []
    chunks = []
    for g in groups:
        # Include preceding *text* as well as audio; padding audio alone anchors the
        # first requested word to the padding boundary in Whisper. Context words are discarded.
        context_ids, begin, end = context_window(
            sentences, g, len(audio) / sr, args.context_seconds
        )
        clip = audio[round(begin * sr) : round(end * sr)]
        source = []
        normalized = []
        parents = []
        for si in context_ids:
            for wi, word in enumerate(tokens(sentences[si]["text"])):
                parent = len(source)
                source.append({"sentence": si, "wordIndex": wi, "word": word})
                for norm in spoken(word):
                    normalized.append(norm)
                    parents.append(parent)
        tick = time.perf_counter()
        aligned = {}
        error = None
        try:
            if args.engine == "mms":
                with torch.inference_mode():
                    emission, _ = model(
                        torch.from_numpy(clip).unsqueeze(0).to(args.device)
                    )
                    spans = aligner(emission[0].cpu(), tokenizer(normalized))
                ratio = len(clip) / sr / emission.shape[1]
                for i, span in enumerate(spans):
                    if span:
                        aligned[i] = {
                            "start": begin + span[0].start * ratio,
                            "end": begin + span[-1].end * ratio,
                            "score": sum(s.score for s in span) / len(span),
                        }
            else:
                result = model.align(
                    clip,
                    " ".join(normalized),
                    language="en",
                    verbose=None,
                    regroup=False,
                    suppress_silence=args.suppress_silence,
                    remove_instant_words=False,
                )
                if result and args.refine:
                    result = model.refine(
                        clip, result, precision=0.02, verbose=None, inplace=True
                    )
                found = []
                if result:
                    for seg in result.segments:
                        for w in seg.words:
                            for text in tokens(w.word):
                                found.append(
                                    {
                                        "text": text,
                                        "start": begin + w.start,
                                        "end": begin + w.end,
                                    }
                                )
                matcher = difflib.SequenceMatcher(
                    a=normalized, b=[w["text"] for w in found], autojunk=False
                )
                for block in matcher.get_matching_blocks():
                    for j in range(block.size):
                        aligned[block.a + j] = found[block.b + j]
        except (RuntimeError, ValueError) as exc:
            import traceback

            traceback.print_exc()
            error = type(exc).__name__ + ": " + str(exc)[:300]
        for i, row in enumerate(source):
            if row["sentence"] not in g:
                continue
            indices = [j for j, parent in enumerate(parents) if parent == i]
            matched = [aligned[j] for j in indices if j in aligned]
            complete = (
                bool(indices)
                and len(matched) == len(indices)
                and all(x["end"] > x["start"] for x in matched)
            )
            rows.append(
                {
                    **row,
                    "normalizedTokens": [normalized[j] for j in indices],
                    "chunkStartMs": round(begin * 1000),
                    "atChunkStart": bool(
                        complete and abs(matched[0]["start"] - begin) <= 0.001
                    ),
                    "startMs": round(matched[0]["start"] * 1000) if complete else None,
                    "endMs": round(matched[-1]["end"] * 1000) if complete else None,
                }
            )
        chunks.append(
            {
                "sentenceIndexes": g,
                "contextSentenceIndexes": context_ids,
                "start": begin,
                "end": end,
                "seconds": time.perf_counter() - tick,
                "normalizedWords": len(normalized),
                "matchedWords": len(aligned),
                "error": error,
            }
        )
        report = {
            "engine": args.engine,
            "device": args.device,
            "computeType": args.compute_type if args.engine == "whisper" else "float32",
            "refine": args.refine,
            "suppressSilence": args.suppress_silence,
            "chunkSeconds": args.chunk_seconds,
            "contextSeconds": args.context_seconds,
            "anchoredTargetWords": sum(w["atChunkStart"] for w in rows),
            "loadSeconds": load_seconds,
            "wallSeconds": time.perf_counter() - started,
            "sentences": len(sentences),
            "words": rows,
            "chunks": chunks,
        }
        Path(args.output).write_text(json.dumps(report, indent=2))
        print(
            json.dumps(
                {
                    "engine": args.engine,
                    "done": g[-1] + 1,
                    "total": len(sentences),
                    "error": error,
                }
            ),
            flush=True,
        )
        if error and ("CUDA" in error or "cuDNN" in error):
            raise RuntimeError(error)


if __name__ == "__main__":
    main()
