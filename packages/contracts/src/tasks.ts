import type { EntityId } from './common.js';
import type { ExerciseMode } from './exercises.js';

export type TaskStatus =
  'draft' | 'queued' | 'running' | 'succeeded' | 'failed' | 'needs_review' | 'cancelled';

/** Every task type the worker can execute. The worker handler map must cover this union. */
export type JobType =
  | 'align'
  | 'analyze_audio'
  | 'backup'
  | 'component_install'
  | 'derived_rebuild'
  | 'error_summary'
  | 'generate'
  | 'library_export'
  | 'local_import'
  | 'local_model_download'
  | 'local_runtime_install'
  | 'local_transcribe'
  | 'ocr_import'
  | 'process_text'
  | 'source_import'
  | 'source_refresh'
  | 'subtitle_ocr'
  | 'transcribe_excerpt'
  | 'translate_segments'
  | 'translation_import'
  | 'url_import'
  | 'video_fetch';

export type ClozeSelector = 'rules' | 'evidence';
export type ClozeDifficulty = 'auto' | 'easy' | 'medium' | 'hard';

/** Optional generation policy fields preserve compatibility with queued legacy tasks. */
export interface GenerateClozeTaskInput extends Record<string, unknown> {
  materialId: EntityId;
  materialRevisionId?: EntityId;
  mode?: ExerciseMode;
  ratio?: number;
  useAI?: boolean;
  selector?: ClozeSelector;
  difficulty?: ClozeDifficulty;
}

export type TaskEventType =
  | 'created'
  | 'input_updated'
  | 'started'
  | 'run_started'
  | 'stage_changed'
  | 'stopped'
  | 'retry_queued'
  | 'restarted'
  | 'succeeded'
  | 'failed'
  | 'needs_review'
  | 'deleted';

export interface TaskEventRecord {
  type: TaskEventType;
  at: string;
  runId?: string;
  message?: string;
}

export type TaskProgressStepStatus =
  'running' | 'completed' | 'warning' | 'failed' | 'cancelled' | 'skipped';
export type TaskProgressStepUnit = 'bytes' | 'seconds' | 'count';

/** A measured stage within one task run. Ratios are present only when the adapter reports them. */
export interface TaskProgressStep {
  key: string;
  label: string;
  status: TaskProgressStepStatus;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  detail?: string;
  completedUnits?: number;
  totalUnits?: number;
  unit?: TaskProgressStepUnit;
  unitLabel?: string;
  measuredProgress?: number;
  processedMs?: number;
  durationMs?: number;
  matchedWords?: number;
  totalWords?: number;
  matchedSegments?: number;
  totalSegments?: number;
}

/** Current run progress, persisted with the task and copied to its run history on finish. */
export interface TaskProgress {
  runId: string;
  startedAt: string;
  updatedAt: string;
  currentStepKey: string;
  steps: TaskProgressStep[];
}

export interface TaskFailureDetails {
  code: string;
  stage: string;
  message: string;
  at: string;
  cause?: string;
  stderr?: string;
  stack?: string;
}

export interface TaskRunRecord<TInput extends Record<string, unknown> = Record<string, unknown>> {
  runId: string;
  attempt: number;
  input: TInput;
  status: Exclude<TaskStatus, 'draft'>;
  stage: string;
  error?: string;
  failure?: TaskFailureDetails;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  progress?: TaskProgress;
}

/** Persistable task data shared across storage and process implementations. */
export interface TaskRecord<TInput extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  type: string;
  status: TaskStatus;
  stage: string;
  input: TInput;
  output?: unknown;
  error?: string;
  failure?: TaskFailureDetails;
  createdAt: string;
  updatedAt: string;
  leaseUntil?: string;
  runId?: string;
  attempts: number;
  runStartedAt?: string;
  nextRunAt?: string;
  checkpoints: Record<string, unknown>;
  progress?: TaskProgress;
  /** Attempts in the current start/restart/retry cycle; total attempts remain in attempts. */
  runAttempt: number;
  /** Version of the user-editable input; processing updates do not change it. */
  inputVersion: number;
  history: TaskRunRecord<TInput>[];
  events: TaskEventRecord[];
}

export interface TaskInputSummary {
  materialId?: string;
  title?: string;
  sourceId?: string;
  sourceItemId?: string;
  transcribe?: boolean;
}

/** Decodes the shared allowlist at persistence and HTTP projection boundaries. */
export function parseTaskInputSummary(value: unknown): TaskInputSummary {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('任务输入摘要必须是对象');
  const result: TaskInputSummary = {};
  for (const key of ['materialId', 'title', 'sourceId', 'sourceItemId'] as const) {
    const field = Reflect.get(value, key);
    if (field === undefined) continue;
    if (typeof field !== 'string') throw new Error(`任务输入摘要 ${key} 必须是文字`);
    result[key] = field;
  }
  if ('transcribe' in value && value.transcribe !== undefined) {
    if (typeof value.transcribe !== 'boolean')
      throw new Error('任务输入摘要 transcribe 必须是布尔值');
    result.transcribe = value.transcribe;
  }
  return result;
}

export type TaskOutputSummaryField =
  | 'id'
  | 'jobId'
  | 'materialId'
  | 'sourceId'
  | 'sourceItemId'
  | 'backupId'
  | 'exportId'
  | 'revisionId'
  | 'exerciseVersionId'
  | 'exerciseId'
  | 'count'
  | 'segmentCount'
  | 'blankCount'
  | 'cueCount'
  | 'translationCount'
  | 'translationCarriedCount'
  | 'translationDroppedCount'
  | 'translationFilledCount'
  | 'translationReplacedCount'
  | 'translationKeptCount'
  | 'translationConflictCount'
  | 'translationNoCueCount'
  | 'translationUnmatchedCueCount'
  | 'translationImportError'
  | 'lowConfidenceCount'
  | 'translatedCount'
  | 'skippedCount'
  | 'warningCount'
  | 'chunkCount'
  | 'success';

export type TaskOutputSummaryArray =
  'segments' | 'blanks' | 'cues' | 'translations' | 'warnings' | 'items';

export const taskOutputSummaryFields = [
  'id',
  'jobId',
  'materialId',
  'sourceId',
  'sourceItemId',
  'backupId',
  'exportId',
  'revisionId',
  'exerciseVersionId',
  'exerciseId',
  'count',
  'segmentCount',
  'blankCount',
  'cueCount',
  'translationCount',
  'translationCarriedCount',
  'translationDroppedCount',
  'translationFilledCount',
  'translationReplacedCount',
  'translationKeptCount',
  'translationConflictCount',
  'translationNoCueCount',
  'translationUnmatchedCueCount',
  'translationImportError',
  'lowConfidenceCount',
  'translatedCount',
  'skippedCount',
  'warningCount',
  'chunkCount',
  'success',
] as const satisfies readonly TaskOutputSummaryField[];

export const taskTranslationSummaryCountFields = [
  'translationCarriedCount',
  'translationDroppedCount',
  'translationFilledCount',
  'translationReplacedCount',
  'translationKeptCount',
  'translationConflictCount',
  'translationNoCueCount',
  'translationUnmatchedCueCount',
] as const satisfies readonly TaskOutputSummaryField[];

export const taskOutputSummaryArrays = [
  'segments',
  'blanks',
  'cues',
  'translations',
  'warnings',
  'items',
] as const satisfies readonly TaskOutputSummaryArray[];

export type TaskPayloadSummaryArray = TaskOutputSummaryArray | 'removed' | 'repairs' | 'changes';

/** Whitelisted payload metadata; translation import errors are bounded to 500 characters. */
export interface TaskPayloadSummary {
  shape: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  byteLength: number;
  booleanValue?: boolean;
  fields?: Partial<Record<TaskOutputSummaryField, string | number | boolean | null>>;
  arrayLengths?: Partial<Record<TaskPayloadSummaryArray, number>>;
}

/** Bounded task-output metadata; full evidence and unmatched subtitle text stay in TaskDetail. */
export interface TaskOutputSummary extends Omit<TaskPayloadSummary, 'arrayLengths'> {
  arrayLengths?: Partial<Record<TaskOutputSummaryArray, number>>;
}

export interface TaskCheckpointSummary {
  externalPending?: boolean;
  retryCount?: number;
  warningCount?: number;
  cleanupRemovedCount?: number;
  cleanupRepairCount?: number;
  deduplicationChangeCount?: number;
  wordVoteChangeCount?: number;
}

/** Small task-list projection. Fetch TaskDetail for complete input, output, checkpoints and history. */
export interface TaskSummary {
  id: string;
  type: string;
  status: TaskStatus;
  stage: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  leaseUntil?: string;
  runId?: string;
  attempts: number;
  runStartedAt?: string;
  nextRunAt?: string;
  progress?: TaskProgress;
  runAttempt: number;
  inputVersion: number;
  historyCount: number;
  inputSummary: TaskInputSummary;
  outputSummary?: TaskOutputSummary;
  checkpointSummary: TaskCheckpointSummary;
}

/** Detail reads keep the complete, backwards-compatible task shape. */
export type TaskDetail = TaskRecord;

/** A bounded, non-mutating ASR request for one continuous range of material segments. */
export interface TranscribeExcerptTaskInput extends Record<string, unknown> {
  materialId: string;
  materialRevisionId: string;
  segmentIds: string[];
  startMs: number;
  endMs: number;
}

/** Candidate text returned for review; it never replaces the source revision by itself. */
export interface TranscribeExcerptTaskOutput {
  materialId: string;
  revisionId: string;
  segmentIds: string[];
  startMs: number;
  endMs: number;
  text: string;
  model: string;
}
