"""Compiled NumPy recurrence; same topology/arithmetic as ctc_checkpoint, no Torch."""

import numpy as np
from numba import njit


@njit(cache=True)
def advance_block(
    previous,
    emissions,
    labels,
    gaps,
    state_gap,
    jump_allowed,
    gap_penalties,
    costs,
    star_enabled,
    skip_enabled,
    trace,
):
    count = len(labels)
    ng = len(gaps)
    directions = np.empty((len(emissions) if trace else 0, count), np.uint8)
    parents = np.empty((len(emissions) if trace else 0, ng), np.int32)
    for t in range(len(emissions)):
        row = emissions[t]
        maximum = np.max(row)
        nonblank = np.max(row[2:])
        values = np.empty(count, np.float32)
        for i in range(count):
            best = previous[i]
            direction = 0
            if i > 0 and previous[i - 1] > best:
                best = previous[i - 1]
                direction = 1
            if i > 1 and jump_allowed[i] and previous[i - 2] > best:
                best = previous[i - 2]
                direction = 2
            observation = np.float64(row[labels[i]])
            g = state_gap[i]
            if star_enabled and g >= 0:
                observation = max(
                    np.float64(row[0]), np.float64(nonblank) - gap_penalties[g]
                )
            values[i] = np.float32(np.float64(best) + observation - np.float64(maximum))
            if trace:
                directions[t, i] = direction
        prefix = -np.inf
        arg = 0
        for g in range(ng):
            parent = g
            if skip_enabled:
                source = np.float32(values[gaps[g]] + costs[g])
                if source >= prefix:
                    prefix = source
                    arg = g
                proposal = np.float32(prefix - costs[g])
                if proposal > values[gaps[g]]:
                    values[gaps[g]] = proposal
                    parent = arg
            if trace:
                parents[t, g] = parent
        previous = values
    return previous, directions, parents
