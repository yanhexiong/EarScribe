export { ListeningApplication } from './application.js';
export type { ListeningApplicationDependencies } from './application.js';
export { LibraryApplication } from './library-application.js';
export type { LibraryApplicationDependencies } from './library-application.js';
export { DomainError } from './errors.js';
export { Task } from './task.js';
export { gradeAnswer } from './grading.js';
export type { GradeAnswerResult } from './grading.js';
export { audioSkipTarget } from './audio-playback.js';
export {
  analyzeErrorForm,
  classifyExpectedOpportunity,
  classifyExpectedOpportunityFromTarget,
  expectedOpportunityTagFromTarget,
} from './error-analysis.js';
export type {
  ErrorFormAnalysis,
  ExpectedOpportunity,
  ExpectedOpportunityTag,
} from './error-analysis.js';
export { aggregateErrorHistory, latestAnalysisByObservation } from './error-history.js';
export type { ErrorGroupBatchQuery } from './error-group-projection.js';
export { contextKey } from './error-history.js';
export { normalizeAnswer, normalizeLexicalKey } from './text-normalization.js';
export {
  isEnglishSourceLanguage,
  mergeSourceCleanupEvidence,
  normalizeEnglishRevisionInput,
} from './source-language-normalization.js';
export { aggregateIndexedErrorHistory, normalizeGroupKey } from './indexed-error-history.js';
export type {
  IndexedErrorMembership,
  IndexedErrorCorrection,
  IndexedHistorySuccess,
} from './indexed-error-history.js';
export { deriveStats } from './statistics.js';
export { deriveStatsFromProjection } from './statistics.js';
export type { StatisticsReadProjection } from './ports/statistics.js';
export type { StatisticsReadPort } from './ports/statistics.js';
export { projectMaterialCatalog } from './material-catalog.js';
export { projectSessionCatalog } from './session-catalog.js';
export { createFsrsScheduler, FsrsScheduler } from './adapters/fsrs-scheduler.js';
export { targetEvidenceRequest } from './target-evidence.js';
export {
  createLibraryLinguisticAnalyzer,
  LibraryLinguisticAnalyzer,
} from './adapters/library-linguistics.js';
export type {
  LinguisticAnalyzerInput,
  LinguisticTargetInput,
  LinguisticAnalyzerPort,
  LinguisticEvidence,
  TargetEvidenceRequest,
  TargetEvidenceSource,
  TargetLinguisticEvidence,
  AnswerLinguisticEvidence,
  TokenChange,
} from './ports/linguistics.js';
export { MemoryUnitOfWork } from './testing/memory-unit-of-work.js';

export * from './translations.js';

export {
  foldClozeLearningLevel,
  CLOZE_LEVEL_ALGORITHM_VERSION,
  type CompletedClozeSession,
  type FoldedClozeLearningLevel,
} from './cloze-learning-level.js';

export { carryTimedTranslations } from './translation-carryover.js';
export * from './study-calendar.js';
