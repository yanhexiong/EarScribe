import type { ErrorFormTag, LearningCauseTag, StatsQuery, StudyStats } from '@listening/contracts';

export interface StatisticsReadProjection {
  submittedBlankCount: number;
  correctBlankCount: number;
  unansweredBlankCount: number;
  distinctErrorObservationCount: number;
  dueReviewCount: number;
  errorFormCounts: Partial<Record<ErrorFormTag, number>>;
  causeCounts: Partial<Record<LearningCauseTag, number>>;
  errorFormOpportunityCounts: Partial<Record<ErrorFormTag, number>>;
}

export interface StatisticsReadPort {
  getStats(query: StatsQuery, now: string): StudyStats;
}
