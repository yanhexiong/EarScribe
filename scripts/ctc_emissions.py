"""Windowed CTC inference helpers shared by prepare and align requests."""

from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np

SAMPLE_RATE = 16000
WINDOW_SAMPLES = 320000
CONTEXT_SAMPLES = 16000
FRAME_SAMPLES = 320
MODEL_STRIDE_MS = 20


def frame_range_for_ms(start_ms, end_ms, frame_count):
    if (
        not np.isfinite(start_ms)
        or not np.isfinite(end_ms)
        or start_ms < 0
        or end_ms <= start_ms
        or not isinstance(frame_count, int)
        or frame_count <= 0
    ):
        raise ValueError("CTC emission range is invalid")
    start = max(0, int(start_ms // MODEL_STRIDE_MS))
    end = min(frame_count, int(np.ceil(end_ms / MODEL_STRIDE_MS)))
    if end <= start:
        raise ValueError("CTC emission range contains no frames")
    return start, end


def slice_emissions(emission, range_ms):
    start, end = frame_range_for_ms(range_ms["startMs"], range_ms["endMs"], len(emission))
    return emission[start:end], start


def window_ranges(sample_count):
    # Feature windows always begin at sample zero; partial requests slice this shared grid.
    return [
        (begin, min(sample_count, begin + WINDOW_SAMPLES))
        for begin in range(0, sample_count, WINDOW_SAMPLES)
    ]


def infer_windows(ranges, infer_one, workers=1, progress=None):
    """Run independent windows concurrently and return them in source order."""
    if workers < 1:
        raise ValueError("CTC window worker count must be positive")
    results = [None] * len(ranges)
    if workers == 1:
        for index, bounds in enumerate(ranges):
            results[index] = infer_one(bounds)
            if progress:
                progress(index + 1, len(ranges))
    else:
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ctc-window") as pool:
            pending = {
                pool.submit(infer_one, bounds): index
                for index, bounds in enumerate(ranges)
            }
            completed = 0
            for future in as_completed(pending):
                results[pending[future]] = future.result()
                completed += 1
                if progress:
                    progress(completed, len(ranges))
    return np.concatenate(results, axis=0)
