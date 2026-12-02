import type { ErrorGroup, ErrorGroupKind, ObservationSource } from '@listening/contracts';
import {
  addErrorGroupObservation,
  createErrorGroupMatcher,
  errorGroupId,
  normalizeErrorGroupKey,
  projectErrorGroups,
  type ErrorGroupBatchQuery,
  type ErrorGroupAccumulator,
} from './error-group-projection.js';

export interface IndexedErrorMembership {
  observationId: string;
  learnerId: string;
  kind: ErrorGroupKind;
  key: string;
  observedAt: string;
  source: ObservationSource;
  contextKey: string;
  attemptId: string | null;
}

export interface IndexedErrorCorrection {
  attemptId: string;
  correctionId: string;
}

export interface IndexedHistorySuccess {
  source: 'dictation' | 'review';
  sourceId: string;
  learnerId: string;
  kind: 'lexical_item' | 'error_form';
  key: string;
  observedAt: string;
  contextKey: string | null;
}

/** Projects the indexed SQL tuples into the same full DTO returned by aggregateErrorHistory. */
export function aggregateIndexedErrorHistory(
  memberships: readonly IndexedErrorMembership[],
  corrections: readonly IndexedErrorCorrection[],
  successes: readonly IndexedHistorySuccess[],
  query: ErrorGroupBatchQuery,
): ErrorGroup[] {
  const correctionsByAttempt = new Map<string, Set<string>>();
  for (const correction of corrections) {
    const ids = correctionsByAttempt.get(correction.attemptId) ?? new Set<string>();
    ids.add(correction.correctionId);
    correctionsByAttempt.set(correction.attemptId, ids);
  }

  const groups = new Map<string, ErrorGroupAccumulator>();
  for (const membership of memberships) {
    const group = addErrorGroupObservation(groups, membership);
    if (membership.attemptId)
      for (const correctionId of correctionsByAttempt.get(membership.attemptId) ?? [])
        group.corrections.add(correctionId);
  }

  const matches = createErrorGroupMatcher(query);
  const requested = new Map([...groups.entries()].filter(([, group]) => matches(group)));
  for (const success of successes) {
    const key = normalizeErrorGroupKey(success.kind, success.key);
    const group = requested.get(errorGroupId(success.kind, key));
    if (!group || !group.lastObservedAt || success.observedAt <= group.lastObservedAt) continue;
    if (success.source === 'review') {
      group.successfulReviews.add(success.sourceId);
    } else if (success.contextKey && group.contexts.has(success.contextKey)) {
      group.repeatedSuccesses.add(success.sourceId);
    } else {
      group.independentSuccesses.add(success.sourceId);
    }
  }

  return projectErrorGroups(groups.values(), query);
}

export function normalizeGroupKey(kind: ErrorGroupKind, key: string): string {
  return normalizeErrorGroupKey(kind, key);
}
