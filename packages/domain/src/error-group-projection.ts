import type {
  ErrorGroup,
  ErrorGroupKind,
  ErrorGroupQuery,
  ObservationSource,
} from '@listening/contracts';
import { normalizeLexicalKey } from './text-normalization.js';

export interface ErrorGroupBatchQuery extends ErrorGroupQuery {
  keys?: readonly string[];
}

export interface ErrorGroupAccumulator {
  learnerId: string;
  kind: ErrorGroupKind;
  key: string;
  label: string;
  observations: Set<string>;
  independentSuccesses: Set<string>;
  repeatedSuccesses: Set<string>;
  corrections: Set<string>;
  reviewObservations: Set<string>;
  successfulReviews: Set<string>;
  contexts: Set<string>;
  firstObservedAt: string | null;
  lastObservedAt: string | null;
  statusCoverage: 'complete' | 'partial' | 'unknown';
}

export interface ErrorGroupObservation {
  learnerId: string;
  kind: ErrorGroupKind;
  key: string;
  observationId: string;
  observedAt: string;
  source: ObservationSource;
  contextKey: string;
}

export function errorGroupId(kind: ErrorGroupKind, key: string): string {
  return `${kind}:${key}`;
}

export function normalizeErrorGroupKey(kind: ErrorGroupKind, key: string): string {
  return kind === 'lexical_item' ? normalizeLexicalKey(key) : key;
}

export function addErrorGroupObservation(
  groups: Map<string, ErrorGroupAccumulator>,
  observation: ErrorGroupObservation,
): ErrorGroupAccumulator {
  const key = normalizeErrorGroupKey(observation.kind, observation.key);
  const id = errorGroupId(observation.kind, key);
  let group = groups.get(id);
  if (!group) {
    group = {
      learnerId: observation.learnerId,
      kind: observation.kind,
      key,
      label: observation.kind === 'lexical_item' ? key : humanize(key),
      observations: new Set(),
      independentSuccesses: new Set(),
      repeatedSuccesses: new Set(),
      corrections: new Set(),
      reviewObservations: new Set(),
      successfulReviews: new Set(),
      contexts: new Set(),
      firstObservedAt: observation.observedAt,
      lastObservedAt: observation.observedAt,
      statusCoverage: 'complete',
    };
    groups.set(id, group);
  }

  group.observations.add(observation.observationId);
  group.contexts.add(observation.contextKey);
  if (observation.source === 'review') group.reviewObservations.add(observation.observationId);
  if (observation.kind === 'error_form' && key === 'undetermined') group.statusCoverage = 'partial';
  if (group.firstObservedAt === null || observation.observedAt < group.firstObservedAt)
    group.firstObservedAt = observation.observedAt;
  if (group.lastObservedAt === null || observation.observedAt > group.lastObservedAt)
    group.lastObservedAt = observation.observedAt;
  return group;
}

export function projectErrorGroups(
  groups: Iterable<ErrorGroupAccumulator>,
  query: ErrorGroupBatchQuery,
): ErrorGroup[] {
  const matches = createErrorGroupMatcher(query);
  return [...groups]
    .filter(matches)
    .map(toErrorGroup)
    .sort(
      (left, right) =>
        right.occurrenceCount - left.occurrenceCount ||
        compareDates(right.lastObservedAt, left.lastObservedAt),
    );
}

export function matchesErrorGroupQuery(
  group: Pick<ErrorGroupAccumulator, 'kind' | 'key'>,
  query: ErrorGroupBatchQuery,
): boolean {
  return createErrorGroupMatcher(query)(group);
}

export function createErrorGroupMatcher(
  query: ErrorGroupBatchQuery,
): (group: Pick<ErrorGroupAccumulator, 'kind' | 'key'>) => boolean {
  const lexicalKey = !query.key ? undefined : normalizeErrorGroupKey('lexical_item', query.key);
  const formKey = !query.key ? undefined : normalizeErrorGroupKey('error_form', query.key);
  const causeKey = !query.key ? undefined : normalizeErrorGroupKey('learning_cause', query.key);
  const lexicalKeys =
    query.keys === undefined
      ? undefined
      : new Set(query.keys.map((key) => normalizeErrorGroupKey('lexical_item', key)));
  const formKeys =
    query.keys === undefined
      ? undefined
      : new Set(query.keys.map((key) => normalizeErrorGroupKey('error_form', key)));
  const causeKeys =
    query.keys === undefined
      ? undefined
      : new Set(query.keys.map((key) => normalizeErrorGroupKey('learning_cause', key)));

  return (group) => {
    const key = normalizeErrorGroupKey(group.kind, group.key);
    const expectedKey =
      group.kind === 'lexical_item' ? lexicalKey : group.kind === 'error_form' ? formKey : causeKey;
    const keys =
      group.kind === 'lexical_item'
        ? lexicalKeys
        : group.kind === 'error_form'
          ? formKeys
          : causeKeys;
    return (
      (!query.kind || group.kind === query.kind) &&
      (expectedKey === undefined || key === expectedKey) &&
      (keys === undefined || keys.has(key))
    );
  };
}

function toErrorGroup(group: ErrorGroupAccumulator): ErrorGroup {
  return {
    id: errorGroupId(group.kind, group.key),
    learnerId: group.learnerId,
    kind: group.kind,
    key: group.key,
    label: group.label,
    observationIds: [...group.observations].sort(),
    independentSuccessAttemptIds: [...group.independentSuccesses].sort(),
    repeatedContextSuccessAttemptIds: [...group.repeatedSuccesses].sort(),
    correctionIds: [...group.corrections].sort(),
    reviewObservationIds: [...group.reviewObservations].sort(),
    successfulReviewAttemptIds: [...group.successfulReviews].sort(),
    occurrenceCount: group.observations.size,
    independentSuccessCount: group.independentSuccesses.size,
    firstObservedAt: group.firstObservedAt,
    lastObservedAt: group.lastObservedAt,
    contextKeys: [...group.contexts].sort(),
    distinctContextCount: group.contexts.size,
    statusCoverage: group.statusCoverage,
  };
}

function humanize(value: string): string {
  return value.replaceAll('_', ' ');
}

function compareDates(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return left.localeCompare(right);
}
