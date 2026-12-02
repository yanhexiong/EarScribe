"""Shared Silero VAD adapter used by standalone and CTC alignment requests."""

import numpy as np
import onnxruntime as ort
import soundfile as sf


def speech_regions(probabilities, samples):
    # Upstream defaults specialized to min_speech=100ms, min_silence=200ms, pad=0.
    start = None
    tentative_end = None
    regions = []
    for i, probability in enumerate(probabilities):
        at = i * 512
        if probability >= 0.5:
            tentative_end = None
            if start is None:
                start = at
        if probability < 0.35 and start is not None:
            if tentative_end is None:
                tentative_end = at
            if at - tentative_end < 3200:
                continue
            if tentative_end - start > 1600:
                regions.append({"startMs": start / 16, "endMs": tentative_end / 16})
            start = tentative_end = None
    if start is not None and samples - start > 1600:
        regions.append({"startMs": start / 16, "endMs": samples / 16})
    return regions


def detect_speech(audio_path, model_path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    session = ort.InferenceSession(
        model_path, options, providers=["CPUExecutionProvider"]
    )
    state = np.zeros((2, 1, 128), dtype=np.float32)
    context = np.zeros((1, 64), dtype=np.float32)
    probabilities = []
    with sf.SoundFile(audio_path) as audio:
        if audio.samplerate != 16000 or audio.channels != 1:
            raise ValueError("VAD requires 16kHz mono WAV")
        samples = len(audio)
        while True:
            wave = audio.read(512, dtype="float32")
            if not len(wave):
                break
            if len(wave) < 512:
                wave = np.pad(wave, (0, 512 - len(wave)))
            joined = np.concatenate((context, wave[None, :]), axis=1)
            probability, state = session.run(
                None,
                {
                    "input": joined,
                    "state": state,
                    "sr": np.array(16000, dtype=np.int64),
                },
            )
            probabilities.append(float(probability[0, 0]))
            context = joined[:, -64:]
    return speech_regions(probabilities, samples)
