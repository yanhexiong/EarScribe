"""Standard CTC Viterbi with bounded checkpoint traceback. No wildcard or skip arcs."""

import numpy as np


def align_standard_numpy(logits, target, checkpoint_frames=256):
    labels = np.zeros(2 * len(target) + 1, dtype=np.int32)
    labels[1::2] = target
    jump_allowed = np.zeros(len(labels), dtype=bool)
    jump_allowed[2:] = (labels[2:] != 0) & (labels[2:] != labels[:-2])

    def step(previous, row, trace=False):
        advance = np.full_like(previous, -np.inf)
        advance[1:] = previous[:-1]
        jump = np.full_like(previous, -np.inf)
        jump[2:] = previous[:-2]
        jump[~jump_allowed] = -np.inf
        direction = (advance > previous).astype(np.uint8) if trace else None
        chosen = np.maximum(previous, advance)
        if trace:
            direction[jump > chosen] = 2
        values = (
            np.maximum(chosen, jump) + row[labels].astype(np.float64) - row.max()
        ).astype(np.float32)
        return values, direction

    previous = np.full(len(labels), -np.inf, dtype=np.float32)
    previous[0] = 0
    checkpoints = []
    for t, row in enumerate(logits):
        if t % checkpoint_frames == 0:
            checkpoints.append(previous.copy())
        previous, _ = step(previous, row)
    state = len(labels) - 1 if previous[-1] >= previous[-2] else len(labels) - 2
    if not np.isfinite(previous[state]):
        raise ValueError("No complete standard CTC path")
    first = np.full(len(target), -1, dtype=np.int32)
    last = first.copy()
    for block in range(len(checkpoints) - 1, -1, -1):
        begin = block * checkpoint_frames
        end = min(len(logits), begin + checkpoint_frames)
        previous = checkpoints[block].copy()
        directions = np.empty((end - begin, len(labels)), dtype=np.uint8)
        for t in range(begin, end):
            previous, directions[t - begin] = step(previous, logits[t], True)
        for t in range(end - 1, begin - 1, -1):
            if state % 2:
                token = state // 2
                first[token] = t
                if last[token] < 0:
                    last[token] = t + 1
            state -= int(directions[t - begin, state])
    if np.any(first < 0):
        raise ValueError("Incomplete standard CTC path")
    return [(int(a), int(b)) for a, b in zip(first, last, strict=True)]


def align_standard(logits, target, checkpoint_frames=256):
    try:
        from ctc_standard_compiled import align_standard_compiled
    except ModuleNotFoundError as error:
        if error.name not in ("numba", "llvmlite"):
            raise
        return align_standard_numpy(logits, target, checkpoint_frames)
    return align_standard_compiled(logits, target, checkpoint_frames)


def retained_frame_range(begin_sample, end_sample, context_start_sample, output_frames):
    """20 ms model stride; remove context without shifting the global frame clock."""
    return (begin_sample - context_start_sample) // 320, min(
        output_frames, (end_sample - context_start_sample) // 320
    )
