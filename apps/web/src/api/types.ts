import type {
  ClozeDifficulty,
  ClozeSelector,
  Attempt,
  Blank,
  CreateExerciseInput,
  EntityId,
  ErrorAnalysis,
  ErrorDetail,
  ErrorFormTag,
  ErrorGroup,
  ExerciseMode,
  ExerciseVersion,
  LearningCauseTag,
  Material,
  MaterialDetail,
  NewSegmentInput,
  ReviewRating,
  Segment,
  SessionDetail,
  StudyStats,
  SubmitAttemptInput,
  SubmitAttemptResult,
  SubmitReviewAnswerResult,
} from '@listening/contracts';

export type Id = EntityId;
export interface ApiEnvelope<T> {
  data: T;
  requestId: string;
}
export interface PageResult<T> {
  items: T[];
  nextCursor?: string | null;
  total?: number;
}
export type MaterialSummary = Material;
export type {
  MaterialDetail,
  Segment,
  Blank,
  ExerciseVersion,
  SessionDetail,
  Attempt,
  ErrorDetail,
  ErrorGroup,
  StudyStats,
};

export type MaterialDetailView = MaterialDetail & { mediaUrl?: string };
export type SessionDetailView = SessionDetail & { mediaId?: Id; mediaUrl?: string };
export interface ExerciseDetailView {
  exerciseVersion: ExerciseVersion;
  blanks: Blank[];
  segments: Segment[];
}
export type AttemptResult = SubmitAttemptResult;

export interface Candidate {
  sourceId?: string;
  id: Id;
  sourceItemId?: string;
  title: string;
  summary?: string | null;
  description?: string;
  url?: string;
  sourceUrl?: string;
  audioUrl?: string;
  transcriptAvailable?: boolean;
  durationMs?: number;
  difficulty?: string;
  topic?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface GenerateExerciseInput {
  materialRevisionId: string;
  mode: ExerciseMode;
  ratio: number;
  useAI?: boolean;
  selector?: ClozeSelector;
  difficulty?: ClozeDifficulty;
  transcribe?: boolean;
  startMs?: number;
  endMs?: number;
}

export interface SourceMetadata {
  id: string;
  title: string;
  description: string;
  subtitle: string;
  color: string;
  ruleRevision: number;
}

export type { ServiceSettings } from '@listening/contracts';

export interface JobCreated {
  jobId?: Id;
  materialId?: Id;
  revisionId?: Id;
  exerciseId?: Id;
  exerciseVersionId?: Id;
  sessionId?: Id;
}

export interface SessionSummary {
  session: SessionDetail['session'];
  materialTitle?: string;
  exerciseVersion?: ExerciseVersion;
  completedSegments: number;
  totalSegments: number;
  updatedAt?: string;
}

export interface BackupSummary {
  id: Id;
  createdAt: string;
  status: string;
  sizeBytes?: number;
  filename?: string;
}

export type AnalysisEdit = {
  lexicalKey?: string | null;
  expectedVersion: number;
  formLabels?: ErrorAnalysis['formLabels'];
  causeLabels?: ErrorAnalysis['causeLabels'];
};

export type {
  CreateExerciseInput,
  NewSegmentInput,
  ReviewRating,
  ErrorFormTag,
  LearningCauseTag,
  SubmitAttemptInput,
};
export type SubmitReviewResult = SubmitReviewAnswerResult;
export type RevisionSegments = NewSegmentInput[];
