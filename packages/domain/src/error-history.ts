import type { AppState, ErrorGroup, LearningCauseTag, Segment } from '@listening/contracts';
import {
  classifyExpectedOpportunity,
  classifyExpectedOpportunityFromTarget,
  isExpectedOpportunityTag,
} from './error-analysis.js';
import {
  addErrorGroupObservation,
  createErrorGroupMatcher,
  errorGroupId,
  projectErrorGroups,
  type ErrorGroupBatchQuery,
  type ErrorGroupAccumulator,
} from './error-group-projection.js';
import type {
  LinguisticAnalyzerPort,
  TargetEvidenceSource,
  TargetLinguisticEvidence,
} from './ports/linguistics.js';
import { normalizeLexicalKey } from './text-normalization.js';
import { targetEvidenceRequest } from './target-evidence.js';

interface SuccessEvidence {
  attemptId: string;
  observedAt: string;
  context: string;
}

interface ReviewSuccessEvidence {
  reviewAttemptId: string;
  observedAt: string;
}

export function aggregateErrorHistory(
  state: AppState,
  query: ErrorGroupBatchQuery,
  analyzer: LinguisticAnalyzerPort,
  targetEvidenceSource?: TargetEvidenceSource,
): ErrorGroup[] {
  const latestAnalysis = latestAnalysisByObservation(state);
  const itemsById = new Map(state.learningItems.map((item) => [item.id, item]));
  const observationsById = new Map(state.errorObservations.map((item) => [item.id, item]));
  const correctionsByAttempt = groupBy(state.attemptCorrections, (entry) => entry.attemptId);
  const observations = state.errorObservations.filter(
    (observation) =>
      observation.learnerId === query.learnerId &&
      (query.includeInvalidated || observation.invalidatedAt === null) &&
      (query.includeDeleted || observation.deletedAt == null),
  );
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
  const targetEvidence = targetEvidenceSource?.getMany(
    state.blanks.flatMap((blank) => {
      const segment = segmentsById.get(blank.segmentId);
      return segment ? [targetEvidenceRequest(blank, segment)] : [];
    }),
  );
  const groups = new Map<string, ErrorGroupAccumulator>();

  for (const observation of observations) {
    const analysis = latestAnalysis.get(observation.id);
    const item = itemsById.get(observation.learningItemId);
    const lexicalKey = normalizeLexicalKey(
      analysis?.lexicalKey || item?.lexicalKey || observation.canonicalAnswer,
    );
    addObservation(
      groups,
      'lexical_item',
      lexicalKey,
      observation.id,
      observation.observedAt,
      observation,
    );

    const formLabels = (analysis?.formLabels ?? []).filter((entry) => entry.status !== 'rejected');
    for (const entry of formLabels) {
      addObservation(
        groups,
        'error_form',
        entry.tag,
        observation.id,
        observation.observedAt,
        observation,
      );
      const group = groups.get(errorGroupId('error_form', entry.tag));
      if (entry.tag === 'undetermined' && group) group.statusCoverage = 'partial';
    }

    for (const entry of (analysis?.causeLabels ?? []).filter(
      (label) => label.status === 'confirmed',
    )) {
      addObservation(
        groups,
        'learning_cause',
        entry.tag,
        observation.id,
        observation.observedAt,
        observation,
      );
    }
  }

  for (const group of groups.values()) {
    for (const observationId of group.observations) {
      const attemptId = observationsById.get(observationId)?.attemptId;
      if (!attemptId) continue;
      for (const correction of correctionsByAttempt.get(attemptId) ?? [])
        group.corrections.add(correction.id);
    }
  }

  const requestedGroups = selectGroupsForQuery(groups, query);
  const successEvidence = indexSuccessfulAttempts(state, requestedGroups, analyzer, targetEvidence);
  const reviewSuccessEvidence = indexSuccessfulReviews(
    state,
    requestedGroups,
    analyzer,
    targetEvidence,
  );
  for (const group of requestedGroups.values()) {
    attachIndependentSuccesses(group, successEvidence, reviewSuccessEvidence);
  }

  return projectErrorGroups(groups.values(), query);
}

export function latestAnalysisByObservation(state: AppState) {
  const latest = new Map<string, (typeof state.errorAnalyses)[number]>();
  for (const analysis of state.errorAnalyses) {
    const current = latest.get(analysis.observationId);
    if (!current || analysis.version > current.version)
      latest.set(analysis.observationId, analysis);
  }
  return latest;
}

export function contextKey(input: {
  materialId: string;
  segmentId: string;
  blankStartOffset: number;
  blankEndOffset: number;
}): string {
  return `${input.materialId}:${input.segmentId}:${input.blankStartOffset}:${input.blankEndOffset}`;
}

function addObservation(
  groups: Map<string, ErrorGroupAccumulator>,
  kind: ErrorGroupAccumulator['kind'],
  key: string,
  observationId: string,
  observedAt: string,
  observation: AppState['errorObservations'][number],
): void {
  addErrorGroupObservation(groups, {
    learnerId: observation.learnerId,
    kind,
    key,
    observationId,
    observedAt,
    source: observation.source,
    contextKey: contextKey({
      materialId: observation.context.materialId,
      segmentId: observation.context.segmentId,
      blankStartOffset: observation.context.blankStartOffset,
      blankEndOffset: observation.context.blankEndOffset,
    }),
  });
}

function indexSuccessfulAttempts(
  state: AppState,
  groups: ReadonlyMap<string, ErrorGroupAccumulator>,
  analyzer: LinguisticAnalyzerPort,
  targetEvidence?: ReadonlyMap<string, TargetLinguisticEvidence>,
): Map<string, SuccessEvidence[]> {
  const candidates = new Map<string, SuccessEvidence[]>();
  const lexicalGroups = groupIdsForKind(groups, 'lexical_item');
  const formGroups = expectedOpportunityGroupIds(groups);
  if (lexicalGroups.size === 0 && formGroups.size === 0) return candidates;
  const versionsById = new Map(state.exerciseVersions.map((item) => [item.id, item]));
  const revisionsById = new Map(state.materialRevisions.map((item) => [item.id, item]));
  const segmentsById = new Map(state.segments.map((item) => [item.id, item]));
  const blanksById = new Map(state.blanks.map((item) => [item.id, item]));
  const seenBlankAttempts = new Set<string>();

  for (const attempt of state.attempts) {
    const version = versionsById.get(attempt.exerciseVersionId);
    if (!version) continue;
    const revision = revisionsById.get(version.materialRevisionId);
    const materialId = revision?.materialId ?? '';
    const segment = segmentsById.get(attempt.segmentId);
    if (!segment) continue;
    for (const outcome of attempt.outcomes) {
      if (!outcome.isCorrect || outcome.state !== 'answered') continue;
      const blankKey = `${attempt.id}:${outcome.blankId}`;
      if (seenBlankAttempts.has(blankKey)) continue;
      seenBlankAttempts.add(blankKey);
      const blank = blanksById.get(outcome.blankId);
      if (!blank) continue;
      const context = contextKey({
        materialId,
        segmentId: segment.id,
        blankStartOffset: blank.startOffset,
        blankEndOffset: blank.endOffset,
      });
      if (lexicalGroups.size) {
        const id = errorGroupId(
          'lexical_item',
          lexicalKeyForBlank(blank, segment, analyzer, targetEvidence),
        );
        if (lexicalGroups.has(id))
          addCandidate(candidates, id, {
            attemptId: attempt.id,
            observedAt: attempt.submittedAt,
            context,
          });
      }
      if (formGroups.size) {
        const target = targetEvidence?.get(blank.id);
        const form = target
          ? classifyExpectedOpportunityFromTarget(blank, target)?.tag
          : classifyExpectedOpportunity(blank, segment, analyzer)?.tag;
        const id = form ? errorGroupId('error_form', form) : null;
        if (id && formGroups.has(id))
          addCandidate(candidates, id, {
            attemptId: attempt.id,
            observedAt: attempt.submittedAt,
            context,
          });
      }
    }
  }
  return candidates;
}

function indexSuccessfulReviews(
  state: AppState,
  groups: ReadonlyMap<string, ErrorGroupAccumulator>,
  analyzer: LinguisticAnalyzerPort,
  targetEvidence?: ReadonlyMap<string, TargetLinguisticEvidence>,
): Map<string, ReviewSuccessEvidence[]> {
  const candidates = new Map<string, ReviewSuccessEvidence[]>();
  const lexicalGroups = groupIdsForKind(groups, 'lexical_item');
  const formGroups = expectedOpportunityGroupIds(groups);
  if (lexicalGroups.size === 0 && formGroups.size === 0) return candidates;
  const cardsById = new Map(state.reviewCards.map((item) => [item.id, item]));
  const itemsById = new Map(state.learningItems.map((item) => [item.id, item]));
  const blanksById = new Map(state.blanks.map((item) => [item.id, item]));
  const segmentsById = new Map(state.segments.map((item) => [item.id, item]));
  for (const attempt of state.reviewAttempts) {
    if (!attempt.isCorrect) continue;
    const card = cardsById.get(attempt.cardId);
    const item = card && itemsById.get(card.learningItemId);
    if (!item) continue;
    if (lexicalGroups.size) {
      const id = errorGroupId('lexical_item', lexicalKeyForItem(item));
      if (lexicalGroups.has(id))
        addCandidate(candidates, id, {
          reviewAttemptId: attempt.id,
          observedAt: attempt.observedAt,
        });
    }
    if (formGroups.size) {
      const blank = blanksById.get(item.blankId);
      const segment = blank && segmentsById.get(blank.segmentId);
      if (!blank || !segment) continue;
      const target = targetEvidence?.get(blank.id);
      const form = target
        ? classifyExpectedOpportunityFromTarget(blank, target)?.tag
        : classifyExpectedOpportunity(blank, segment, analyzer)?.tag;
      const id = form ? errorGroupId('error_form', form) : null;
      if (id && formGroups.has(id))
        addCandidate(candidates, id, {
          reviewAttemptId: attempt.id,
          observedAt: attempt.observedAt,
        });
    }
  }
  return candidates;
}

function attachIndependentSuccesses(
  group: ErrorGroupAccumulator,
  attemptEvidence: ReadonlyMap<string, readonly SuccessEvidence[]>,
  reviewEvidence: ReadonlyMap<string, readonly ReviewSuccessEvidence[]>,
): void {
  if (!group.lastObservedAt) return;
  const id = errorGroupId(group.kind, group.key);
  const contexts = group.contexts;
  for (const candidate of attemptEvidence.get(id) ?? []) {
    if (candidate.observedAt <= group.lastObservedAt) continue;
    if (contexts.has(candidate.context)) group.repeatedSuccesses.add(candidate.attemptId);
    else group.independentSuccesses.add(candidate.attemptId);
  }
  for (const candidate of reviewEvidence.get(id) ?? []) {
    if (candidate.observedAt > group.lastObservedAt && candidate.reviewAttemptId)
      group.successfulReviews.add(candidate.reviewAttemptId);
  }
}

function addCandidate<T>(index: Map<string, T[]>, id: string, candidate: T): void {
  const candidates = index.get(id) ?? [];
  candidates.push(candidate);
  index.set(id, candidates);
}

function groupIdsForKind(
  groups: ReadonlyMap<string, ErrorGroupAccumulator>,
  kind: 'lexical_item' | 'error_form',
): Set<string> {
  return new Set(
    [...groups.values()]
      .filter((group) => group.kind === kind)
      .map((group) => errorGroupId(group.kind, group.key)),
  );
}

function expectedOpportunityGroupIds(
  groups: ReadonlyMap<string, ErrorGroupAccumulator>,
): Set<string> {
  return new Set(
    [...groups.values()]
      .filter((group) => group.kind === 'error_form' && isExpectedOpportunityTag(group.key))
      .map((group) => errorGroupId(group.kind, group.key)),
  );
}

function selectGroupsForQuery(
  groups: ReadonlyMap<string, ErrorGroupAccumulator>,
  query: ErrorGroupBatchQuery,
): Map<string, ErrorGroupAccumulator> {
  const matches = createErrorGroupMatcher(query);
  return new Map([...groups.entries()].filter(([, group]) => matches(group)));
}

function groupBy<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    const group = groups.get(id) ?? [];
    group.push(value);
    groups.set(id, group);
  }
  return groups;
}

function lexicalKeyForBlank(
  blank: AppState['blanks'][number],
  segment: Segment,
  analyzer: LinguisticAnalyzerPort,
  targetEvidence?: ReadonlyMap<string, TargetLinguisticEvidence>,
): string {
  if (blank.targetLemma) return normalizeLexicalKey(blank.targetLemma);
  const target = targetEvidence?.get(blank.id);
  if (target) return normalizeLexicalKey(target.lemma ?? blank.answer);
  const evidence = analyzer.inspect({
    contextText: segment.text,
    targetStartOffset: blank.startOffset,
    targetEndOffset: blank.endOffset,
    expectedAnswer: blank.answer,
    submittedAnswer: blank.answer,
    partOfSpeechHint: blank.partOfSpeechHint,
  });
  return normalizeLexicalKey(evidence.lemma ?? blank.answer);
}

function lexicalKeyForItem(item: AppState['learningItems'][number]): string {
  return normalizeLexicalKey(item.lexicalKey || item.targetText);
}
