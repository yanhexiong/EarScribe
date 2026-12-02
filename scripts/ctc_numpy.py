"""Standard CTC Viterbi recurrence, numpy only; no neural runtime or PyTorch.

Blank/stay/advance/skip transitions follow the original CTC topology. Optional
free context is for a keyword inside an audio window, never for whole-track text.
"""

import numpy as np


def align_ctc(logits, target, blank=0, free_context=False):
    target = np.asarray(target, dtype=np.int32)
    n, count = len(logits), len(target)
    if not count or n < count + int(np.sum(target[1:] == target[:-1])):
        raise ValueError("CTC capacity is insufficient")
    labels = np.full(2 * count + 1, blank, dtype=np.int32)
    labels[1::2] = target
    skip = np.zeros(len(labels), dtype=bool)
    skip[2:] = (labels[2:] != blank) & (labels[2:] != labels[:-2])
    prev = np.full(len(labels), -np.inf, dtype=np.float32)
    prev[0] = 0
    back = np.zeros((n, len(labels)), dtype=np.uint8)
    best = (-np.inf, n - 1, len(labels) - 1)
    for t, emission in enumerate(logits):
        stay = prev
        advance = np.concatenate(([-np.inf], prev[:-1]))
        jump = np.concatenate(([-np.inf, -np.inf], prev[:-2]))
        jump[~skip] = -np.inf
        direction = (advance > stay).astype(np.uint8)
        chosen = np.maximum(stay, advance)
        use_jump = jump > chosen
        direction[use_jump] = 2
        chosen[use_jump] = jump[use_jump]
        # Subtracting the best frame logit leaves global paths unchanged. With
        # free context it gives unassigned prefix/suffix a wildcard emission.
        prev = (chosen + emission[labels] - emission.max()).astype(np.float32)
        if free_context:
            prev[0] = 0
        back[t] = direction
        state = len(labels) - 1 if prev[-1] >= prev[-2] else len(labels) - 2
        if (free_context and prev[state] > best[0]) or t == n - 1 and not free_context:
            best = (float(prev[state]), t, state)
    value, last, state = best
    if not np.isfinite(value):
        raise ValueError("No complete CTC path")
    positions = [[] for _ in target]
    for t in range(last, -1, -1):
        if state % 2:
            positions[state // 2].append(t)
        state -= int(back[t, state])
        if free_context and state == 0:
            break
    if any(not p for p in positions):
        raise ValueError("CTC path omitted a target token")
    return [(min(p), max(p) + 1) for p in positions], value


def window_boundary_ms(frame, window_start_sample, sample_rate=16000, stride=320):
    """Map a local emission frame back to original media, without rounding the seek."""
    return round((window_start_sample + frame * stride) * 1000 / sample_rate)
