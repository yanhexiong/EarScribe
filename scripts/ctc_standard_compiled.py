"""Numba implementation of standard CTC with the NumPy reference tie order."""

import numpy as np
from numba import njit


@njit(cache=True)
def _step(previous, row, labels, jump_allowed, trace):
    values = np.empty_like(previous)
    directions = np.empty(len(previous), dtype=np.uint8)
    row_maximum = np.max(row)
    for state in range(len(previous)):
        best = previous[state]
        direction = 0
        if state > 0 and previous[state - 1] > best:
            best = previous[state - 1]
            direction = 1
        if state > 1 and jump_allowed[state] and previous[state - 2] > best:
            best = previous[state - 2]
            direction = 2
        values[state] = np.float32(
            np.float64(best)
            + np.float64(row[labels[state]])
            - np.float64(row_maximum)
        )
        if trace:
            directions[state] = direction
    return values, directions


@njit(cache=True)
def _advance_block(previous, logits, labels, jump_allowed):
    current = previous.copy()
    for frame in range(len(logits)):
        current, _ = _step(current, logits[frame], labels, jump_allowed, False)
    return current


@njit(cache=True)
def _traceback_block(previous, logits, labels, jump_allowed):
    current = previous.copy()
    directions = np.empty((len(logits), len(labels)), dtype=np.uint8)
    for frame in range(len(logits)):
        current, directions[frame] = _step(
            current, logits[frame], labels, jump_allowed, True
        )
    return directions


def align_standard_compiled(logits, target, checkpoint_frames=256):
    labels = np.zeros(2 * len(target) + 1, dtype=np.int32)
    labels[1::2] = target
    jump_allowed = np.zeros(len(labels), dtype=np.bool_)
    jump_allowed[2:] = (labels[2:] != 0) & (labels[2:] != labels[:-2])

    previous = np.full(len(labels), -np.inf, dtype=np.float32)
    previous[0] = 0
    checkpoints = []
    for begin in range(0, len(logits), checkpoint_frames):
        end = min(len(logits), begin + checkpoint_frames)
        checkpoints.append(previous.copy())
        previous = _advance_block(previous, logits[begin:end], labels, jump_allowed)

    state = len(labels) - 1 if previous[-1] >= previous[-2] else len(labels) - 2
    if not np.isfinite(previous[state]):
        raise ValueError("No complete standard CTC path")
    first = np.full(len(target), -1, dtype=np.int32)
    last = first.copy()
    for block in range(len(checkpoints) - 1, -1, -1):
        begin = block * checkpoint_frames
        end = min(len(logits), begin + checkpoint_frames)
        directions = _traceback_block(
            checkpoints[block], logits[begin:end], labels, jump_allowed
        )
        for frame in range(end - 1, begin - 1, -1):
            local = frame - begin
            if state % 2:
                token = state // 2
                first[token] = frame
                if last[token] < 0:
                    last[token] = frame + 1
            state -= int(directions[local, state])
    if np.any(first < 0):
        raise ValueError("Incomplete standard CTC path")
    return [(int(start), int(end)) for start, end in zip(first, last, strict=True)]
