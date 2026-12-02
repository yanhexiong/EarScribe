import type {
  AppState,
  ErrorFormTag,
  LearningCauseTag,
  StatsQuery,
  StudyStats,
} from '@listening/contracts';
import {
  classifyExpectedOpportunity,
  classifyExpectedOpportunityFromTarget,
} from './error-analysis.js';
import { latestAnalysisByObservation } from './error-history.js';
import type { LinguisticAnalyzerPort, TargetEvidenceSource } from './ports/linguistics.js';
import { targetEvidenceRequest } from './target-evidence.js';
import type { StatisticsReadProjection } from './ports/statistics.js';

export function deriveStats(
  state: AppState,
  query: StatsQuery,
  now: string,
  analyzer: LinguisticAnalyzerPort,
  targetEvidenceSource?: TargetEvidenceSource,
): StudyStats {
  const withinRange = (value: string) =>
    (!query.from || value >= query.from) && (!query.to || value <= query.to);
  const learnerAttempts = state.attempts.filter(
    (attempt) => attempt.learnerId === query.learnerId && withinRange(attempt.submittedAt),
  );
  const activeObservations = state.errorObservations.filter(
    (observation) =>
      observation.learnerId === query.learnerId &&
      observation.invalidatedAt === null &&
      observation.deletedAt == null &&
      withinRange(observation.observedAt),
  );
  const activeObservationKeys = new Set(
    activeObservations.map(
      (observation) =>
        `${observation.attemptId ?? observation.reviewAttemptId}:${observation.blankId}`,
    ),
  );
  const invalidObservationKeys = new Set(
    state.errorObservations
      .filter(
        (observation) =>
          observation.learnerId === query.learnerId && observation.invalidatedAt !== null,
      )
      .map(
        (observation) =>
          `${observation.attemptId ?? observation.reviewAttemptId}:${observation.blankId}`,
      ),
  );
  const latestAnalysis = latestAnalysisByObservation(state);
  const blanksById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
  const targetEvidence = targetEvidenceSource?.getMany(
    state.blanks.flatMap((blank) => {
      const segment = segmentsById.get(blank.segmentId);
      return segment ? [targetEvidenceRequest(blank, segment)] : [];
    }),
  );

  let submittedBlankCount = 0;
  let wrongBlankCount = 0;
  let correctBlankCount = 0;
  let unansweredBlankCount = 0;
  const errorFormCounts: Partial<Record<ErrorFormTag, number>> = {};
  const causeCounts: Partial<Record<LearningCauseTag, number>> = {};
  const errorFormOpportunityCounts: Partial<Record<ErrorFormTag, number>> = {};

  for (const attempt of learnerAttempts) {
    for (const outcome of attempt.outcomes) {
      const observationKey = `${attempt.id}:${outcome.blankId}`;
      if (invalidObservationKeys.has(observationKey)) continue;
      submittedBlankCount += 1;
      if (outcome.isCorrect) correctBlankCount += 1;
      else {
        wrongBlankCount += 1;
        if (outcome.state !== 'answered') unansweredBlankCount += 1;
      }

      const blank = blanksById.get(outcome.blankId);
      const segment = blank && segmentsById.get(blank.segmentId);
      if (!blank || !segment) continue;
      const stored = targetEvidence?.get(blank.id);
      const opportunity = stored
        ? classifyExpectedOpportunityFromTarget(blank, stored)
        : classifyExpectedOpportunity(blank, segment, analyzer);
      if (opportunity)
        errorFormOpportunityCounts[opportunity.tag] =
          (errorFormOpportunityCounts[opportunity.tag] ?? 0) + 1;
    }
  }

  for (const observation of activeObservations) {
    const analysis = latestAnalysis.get(observation.id);
    const seenForms = new Set<ErrorFormTag>();
    for (const label of analysis?.formLabels ?? []) {
      if (label.status === 'rejected' || seenForms.has(label.tag)) continue;
      seenForms.add(label.tag);
      errorFormCounts[label.tag] = (errorFormCounts[label.tag] ?? 0) + 1;
    }
    const seenCauses = new Set<LearningCauseTag>();
    for (const label of analysis?.causeLabels ?? []) {
      if (label.status !== 'confirmed' || seenCauses.has(label.tag)) continue;
      seenCauses.add(label.tag);
      causeCounts[label.tag] = (causeCounts[label.tag] ?? 0) + 1;
    }
  }

  const dueReviewCount = state.reviewCards.filter(
    (card) =>
      card.learnerId === query.learnerId &&
      !['suspended', 'archived'].includes(card.status) &&
      card.dueAt <= now,
  ).length;

  return {
    learnerId: query.learnerId,
    submittedBlankCount,
    wrongBlankCount,
    correctBlankCount,
    unansweredBlankCount,
    distinctErrorObservationCount: activeObservationKeys.size,
    independentSuccessCount: correctBlankCount,
    dueReviewCount,
    errorFormCounts,
    causeCounts,
    errorFormOpportunityCounts,
    from: query.from ?? null,
    to: query.to ?? null,
  };
}

export function deriveStatsFromProjection(
  query: StatsQuery,
  projection: StatisticsReadProjection,
): StudyStats {
  const wrongBlankCount = projection.submittedBlankCount - projection.correctBlankCount;
  return {
    learnerId: query.learnerId,
    submittedBlankCount: projection.submittedBlankCount,
    wrongBlankCount,
    correctBlankCount: projection.correctBlankCount,
    unansweredBlankCount: projection.unansweredBlankCount,
    distinctErrorObservationCount: projection.distinctErrorObservationCount,
    independentSuccessCount: projection.correctBlankCount,
    dueReviewCount: projection.dueReviewCount,
    errorFormCounts: projection.errorFormCounts,
    causeCounts: projection.causeCounts,
    errorFormOpportunityCounts: projection.errorFormOpportunityCounts,
    from: query.from ?? null,
    to: query.to ?? null,
  };
}
