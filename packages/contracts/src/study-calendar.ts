import type { DailyPlanTask } from './library.js';
import type { ReviewRating } from './review-state.js';

export interface StudyCalendarCounts {
  date: string;
  dictationCount: number;
  reviewCount: number;
  errorCount: number;
  masteryCount: number;
  plannedTaskCount: number;
  completedTaskCount: number;
}

export interface StudyCalendarMonth {
  month: string;
  days: StudyCalendarCounts[];
}

export interface StudyCalendarMaterial {
  materialId: string | null;
  materialTitle: string | null;
}

export interface StudyCalendarDictation extends StudyCalendarMaterial {
  sessionId: string;
  exerciseTitle: string | null;
  occurredAt: string;
  activity: 'started' | 'submitted' | 'completed';
  submittedBlankCount: number;
  correctBlankCount: number;
  wrongBlankCount: number;
  accuracy: number | null;
}

export interface StudyCalendarReview extends StudyCalendarMaterial {
  reviewAttemptId: string;
  cardId: string;
  occurredAt: string;
  target: string | null;
  answered: boolean;
  isCorrect: boolean;
  rating: ReviewRating | null;
}

export interface StudyCalendarError extends StudyCalendarMaterial {
  observationId: string;
  occurredAt: string;
  source: 'dictation' | 'review';
  expectedAnswer: string;
  answer: string;
  sessionId: string | null;
  cardId: string | null;
}

export interface StudyCalendarMastery extends StudyCalendarMaterial {
  id: string;
  occurredAt: string;
  target: string;
  source: 'dictation' | 'review';
  sessionId: string | null;
  cardId: string | null;
}

export interface StudyCalendarTask {
  id: string;
  title: string;
  kind: DailyPlanTask['kind'];
  plannedDate: string;
  plannedAt: string;
  estimatedMinutes: number;
  completedAt: string | null;
  sessionId: string | null;
  reviewCardId: string | null;
}

export interface StudyCalendarDay {
  date: string;
  summary: StudyCalendarCounts;
  dictations: StudyCalendarDictation[];
  reviews: StudyCalendarReview[];
  errors: StudyCalendarError[];
  mastery: StudyCalendarMastery[];
  planTasks: StudyCalendarTask[];
}
