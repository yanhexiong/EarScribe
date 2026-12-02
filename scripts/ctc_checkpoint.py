"""CTC Viterbi with optional wildcard gaps, whole-word epsilon skips and checkpoint traceback.

The graph is acyclic except emission-consuming self loops. Word skip closure is
a prefix maximum over boundary states, so consecutive skipped words are legal.
Checkpoints recompute one bounded block during traceback; no T x states matrix.
"""

import numpy as np


def align_checkpoint(
    logits,
    target,
    word_ends,
    sentence_ends=(),
    *,
    star_penalty=None,
    skip_penalty=None,
    checkpoint_frames=256,
    backend="numpy",
):
    target = np.asarray(target, dtype=np.int32)
    labels = np.zeros(2 * len(target) + 1, dtype=np.int32)
    labels[1::2] = target
    gaps = np.asarray([0] + [2 * (p + 1) for p in word_ends], dtype=np.int32)
    if len(set(gaps)) != len(gaps) or gaps[-1] != len(labels) - 1:
        raise ValueError("Word boundaries must partition all target tokens")
    state_gap = np.full(len(labels), -1, dtype=np.int32)
    state_gap[gaps] = np.arange(len(gaps))
    jump_allowed = np.zeros(len(labels), dtype=bool)
    jump_allowed[2:] = (labels[2:] != 0) & (labels[2:] != labels[:-2])
    costs = np.arange(len(gaps), dtype=np.float32) * (skip_penalty or 0)
    gap_penalties = np.full(len(gaps), (star_penalty or 0) + 1.5, dtype=np.float64)
    gap_penalties[0] = gap_penalties[-1] = star_penalty or 0
    for word in sentence_ends:
        gap_penalties[word + 1] = star_penalty or 0
    identities = np.arange(len(gaps), dtype=np.int32)

    def closure(values, trace=True):
        parents = identities
        if skip_penalty is not None:
            source = values[gaps] + costs
            best = np.maximum.accumulate(source)
            proposal = best - costs
            if trace:
                arg = np.maximum.accumulate(np.where(source == best, identities, 0))
                parents = np.where(proposal > values[gaps], arg, identities)
            values[gaps] = np.maximum(values[gaps], proposal)
        return values, parents

    def step(previous, row, trace=True):
        advance = np.empty_like(previous)
        advance[0] = -np.inf
        advance[1:] = previous[:-1]
        jump = np.empty_like(previous)
        jump[:2] = -np.inf
        jump[2:] = previous[:-2]
        jump[~jump_allowed] = -np.inf
        direction = (advance > previous).astype(np.uint8) if trace else None
        chosen = np.maximum(previous, advance)
        if trace:
            jumped = jump > chosen
            direction[jumped] = 2
        chosen = np.maximum(chosen, jump)
        observation = row[labels].astype(np.float64)
        if star_penalty is not None:
            observation[gaps] = np.maximum(row[0], row[2:].max() - gap_penalties)
        values = (chosen + observation - row.max()).astype(np.float32)
        values, parents = closure(values, trace)
        return values, direction, parents

    previous = np.full(len(labels), -np.inf, dtype=np.float32)
    previous[0] = 0
    previous, _ = closure(previous)
    checkpoints = []
    if backend == "numba":
        from ctc_numba import advance_block

        def compiled(prev, begin, end, trace):
            return advance_block(
                prev,
                logits[begin:end],
                labels,
                gaps,
                state_gap,
                jump_allowed,
                gap_penalties,
                costs,
                star_penalty is not None,
                skip_penalty is not None,
                trace,
            )

        for begin in range(0, len(logits), checkpoint_frames):
            checkpoints.append(previous.copy())
            previous, _, _ = compiled(
                previous, begin, min(len(logits), begin + checkpoint_frames), False
            )
    else:
        for t, row in enumerate(logits):
            if t % checkpoint_frames == 0:
                checkpoints.append(previous.copy())
            previous, _, _ = step(previous, row, False)
    state = len(labels) - 1 if previous[-1] >= previous[-2] else len(labels) - 2
    score = float(previous[state])
    if not np.isfinite(score):
        raise ValueError("No complete CTC path")
    first = np.full(len(target), -1, dtype=np.int32)
    last = first.copy()
    path = np.full(len(logits), -1, dtype=np.int32)
    star_frames = []
    for block in range(len(checkpoints) - 1, -1, -1):
        begin = block * checkpoint_frames
        end = min(len(logits), begin + checkpoint_frames)
        previous = checkpoints[block].copy()
        if backend == "numba":
            previous, directions, parents = compiled(previous, begin, end, True)
        else:
            directions = np.empty((end - begin, len(labels)), dtype=np.uint8)
            parents = np.empty((end - begin, len(gaps)), dtype=np.int32)
            for local, t in enumerate(range(begin, end)):
                previous, directions[local], parents[local] = step(previous, logits[t])
        for t in range(end - 1, begin - 1, -1):
            local = t - begin
            gap = state_gap[state]
            if gap >= 0:
                state = int(gaps[parents[local, gap]])
            path[t] = state
            if state % 2:
                token = state // 2
                first[token] = t
                if last[token] < 0:
                    last[token] = t + 1
            elif star_penalty is not None and state_gap[state] >= 0:
                g = state_gap[state]
                if logits[t, 2:].max() - gap_penalties[g] > logits[t, 0]:
                    star_frames.append(t)
            state -= int(directions[local, state])
    spans = [
        None if a < 0 else (int(a), int(b)) for a, b in zip(first, last, strict=True)
    ]
    return {
        "spans": spans,
        "score": score,
        "starFrames": star_frames,
        "path": path,
        "checkpointCount": len(checkpoints),
        "maxTracebackFrames": checkpoint_frames,
    }
