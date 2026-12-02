import { defaultTransport } from './connection';
import { ApiFailure } from './transport';
export { ApiFailure } from './transport';
import type { AutosaveRevisionResult } from '@listening/contracts';
import type {
  DerivedRebuildProgress,
  CreateShelfInput,
  BookshelfDetail,
  ImportRuleOptions,
  MaterialListItem,
  MaterialProcessingOptions,
  TranslationAcquisitionOptions,
  ParserRule,
  ParserRuleInfo,
  ParserRuleBundle,
  UrlImportInput,
  WebImportPreview,
} from '@listening/contracts';
import type {
  ClozeLevelView,
  LibraryApplicationPort,
  SessionDetail,
  SubmitUnitInput,
} from '@listening/contracts';
import type {
  CreateExerciseInput,
  CreateRevisionInput,
  CreateLearningItemInput,
  CorrectAttemptInput,
  DraftExerciseResult,
  DueReviewItem,
  ErrorDetail,
  ErrorGroup,
  LearningItem,
  MaterialDetail,
  MaterialRevision,
  UpdateMaterialMetadataInput,
  ReviewRating,
  SessionDraft,
  StudyStats,
  SubmitAttemptResult,
  SubmitReviewAnswerResult,
  UpdateExerciseInput,
  UpdateRevisionInput,
} from '@listening/contracts';
import type {
  BackupSummary,
  Candidate,
  ExerciseDetailView,
  GenerateExerciseInput,
  JobCreated,
  PageResult,
  ServiceSettings,
  SourceMetadata,
  SessionSummary,
} from './types';
import type { ComponentId, ComponentView, TaskDetail, TaskSummary } from '@listening/contracts';
import { createLocalSpeechApi, type LocalSpeechApi } from './local-speech-api';
import { createModelSettingsApi, type ModelSettingsApi } from './model-settings-api';
import { createStudyCalendarApi, type StudyCalendarApi } from './study-calendar-api';

export function derivedRebuildProgress(error: unknown): DerivedRebuildProgress | undefined {
  if (!(error instanceof ApiFailure) || error.code !== 'derived_rebuilding') return undefined;
  const details = error.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const progressPercent = Reflect.get(details, 'progressPercent');
  const processed = Reflect.get(details, 'processed');
  const total = Reflect.get(details, 'total');
  if (
    typeof progressPercent !== 'number' ||
    typeof processed !== 'number' ||
    typeof total !== 'number'
  )
    return undefined;
  return { progressPercent, processed, total };
}

export function isDerivedRebuilding(error: unknown): error is ApiFailure {
  return error instanceof ApiFailure && error.code === 'derived_rebuilding';
}

interface SpeechOptions {
  voice?: string;
  speed?: number;
}

export interface ListeningApi extends LocalSpeechApi, ModelSettingsApi, StudyCalendarApi {
  createLocalImportTask(input: {
    title: string;
    language?: string;
    format: import('@listening/contracts').LocalTextFormat;
    media?: File;
    mediaKind: 'audio' | 'video';
    document?: File;
    text?: string;
    autoStart: boolean;
    taskId?: string;
    expectedVersion?: number;
    removeMedia?: boolean;
    removeDocument?: boolean;
    examPackPath?: string;
    collectionId?: string | null;
    importRuleId?: string | null;
    importOverrides?: ImportRuleOptions;
  }): Promise<JobCreated>;
  listParserRules(): Promise<ParserRuleInfo[]>;
  saveParserRule(rule: ParserRule, expectedVersion?: number): Promise<ParserRuleInfo>;
  setParserRuleEnabled(id: string, enabled: boolean): Promise<ParserRuleInfo>;
  deleteParserRule(id: string): Promise<void>;
  importParserRules(bundle: ParserRuleBundle): Promise<ParserRuleInfo[]>;
  exportParserRules(): Promise<ParserRuleBundle>;
  previewUrl(
    input: Omit<UrlImportInput, 'collectionId' | 'translation'>,
    signal?: AbortSignal,
  ): Promise<WebImportPreview>;
  importUrl(input: UrlImportInput): Promise<JobCreated>;
  importOcr(input: {
    document?: File;
    url?: string;
    title?: string;
    language?: string;
    parseMode?: 'auto' | 'ocr' | 'vlm';
    collectionId?: string | null;
  }): Promise<JobCreated>;

  listShelves(
    ...args: Parameters<LibraryApplicationPort['listShelves']>
  ): Promise<ReturnType<LibraryApplicationPort['listShelves']>>;
  getShelf(
    ...args: Parameters<LibraryApplicationPort['getShelf']>
  ): Promise<ReturnType<LibraryApplicationPort['getShelf']>>;
  createShelf(input: CreateShelfInput, coverFile?: File): Promise<BookshelfDetail>;
  updateShelf(
    id: string,
    input: CreateShelfInput & { expectedVersion: number },
    coverFile?: File,
  ): Promise<BookshelfDetail>;
  removeShelf(
    ...args: Parameters<LibraryApplicationPort['removeShelf']>
  ): Promise<ReturnType<LibraryApplicationPort['removeShelf']>>;
  getPlanSettings(
    ...args: Parameters<LibraryApplicationPort['getPlanSettings']>
  ): Promise<ReturnType<LibraryApplicationPort['getPlanSettings']>>;
  updatePlanSettings(
    ...args: Parameters<LibraryApplicationPort['updatePlanSettings']>
  ): Promise<ReturnType<LibraryApplicationPort['updatePlanSettings']>>;
  getTodayPlan(
    ...args: Parameters<LibraryApplicationPort['getTodayPlan']>
  ): Promise<ReturnType<LibraryApplicationPort['getTodayPlan']>>;
  generateTodayPlan(
    ...args: Parameters<LibraryApplicationPort['generateTodayPlan']>
  ): Promise<ReturnType<LibraryApplicationPort['generateTodayPlan']>>;
  startPlanTask(taskId: string): Promise<SessionDetail>;
  listLibraryMaterials(
    ...args: Parameters<LibraryApplicationPort['listMaterialOptions']>
  ): Promise<ReturnType<LibraryApplicationPort['listMaterialOptions']>>;
  addShelfEntry(
    ...args: Parameters<LibraryApplicationPort['addEntry']>
  ): Promise<ReturnType<LibraryApplicationPort['addEntry']>>;
  updateShelfEntry(
    ...args: Parameters<LibraryApplicationPort['updateEntry']>
  ): Promise<ReturnType<LibraryApplicationPort['updateEntry']>>;
  removeShelfEntry(
    ...args: Parameters<LibraryApplicationPort['removeEntry']>
  ): Promise<ReturnType<LibraryApplicationPort['removeEntry']>>;
  startShelfEntry(
    shelfId: string,
    entryId: string,
    expectedExerciseVersionId?: string,
  ): Promise<SessionDetail>;
  submitUnit(input: SubmitUnitInput): Promise<SessionDetail>;
  getStats(): Promise<StudyStats>;
  /** The learner's replayed dictation level; rebuilding while statistics are reindexed. */
  getClozeLevel(): Promise<ClozeLevelView>;
  listMaterials(query?: string): Promise<MaterialListItem[]>;
  getMaterial(id: string, revisionId?: string): Promise<MaterialDetail>;
  updateMaterial(id: string, input: UpdateMaterialMetadataInput): Promise<MaterialDetail>;
  attachMaterialAudio(materialId: string, file: File, revisionId?: string): Promise<MaterialDetail>;
  speakText(input: SpeechOptions & { text: string }, signal?: AbortSignal): Promise<Blob>;
  speakReview(cardId: string, signal?: AbortSignal): Promise<Blob>;
  synthesizeMaterialAudio(
    materialId: string,
    input?: SpeechOptions & { revisionId?: string },
    signal?: AbortSignal,
  ): Promise<MaterialDetail>;
  importMaterial(input: {
    audio?: File;
    document?: File;
    title: string;
    text?: string;
    format?: 'text' | 'srt' | 'vtt' | 'html' | 'pdf' | 'epub';
  }): Promise<JobCreated>;
  createRevision(materialId: string, input: CreateRevisionInput): Promise<MaterialRevision>;
  updateRevision(
    id: string,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): Promise<MaterialRevision>;
  /** Debounced draft save; forks a working draft once from a published revision (FE-54). */
  autosaveRevision(
    id: string,
    expectedVersion: number,
    input: Omit<UpdateRevisionInput, 'status'>,
    /** `keepalive` lets the request outlive a closing tab (browsers cap such bodies at 64 KB). */
    options?: { keepalive?: boolean },
  ): Promise<AutosaveRevisionResult>;
  publishRevision(id: string, expectedVersion: number): Promise<MaterialDetail>;
  alignMaterial(
    materialId: string,
    input: {
      materialRevisionId?: string;
      transcribe: boolean;
      language?: 'en' | 'zh' | 'auto';
      chunkSeconds?: number;
      startMs?: number;
      endMs?: number;
      exerciseVersionId?: string;
      exerciseExpectedVersion?: number;
      processingOptions?: MaterialProcessingOptions;
    } & TranslationAcquisitionOptions,
  ): Promise<JobCreated>;
  transcribeExcerpt(
    materialId: string,
    input: {
      materialRevisionId: string;
      segmentIds: string[];
      startMs: number;
      endMs: number;
    },
  ): Promise<JobCreated>;
  generateExercise(materialId: string, input: GenerateExerciseInput): Promise<JobCreated>;
  processMaterial(
    materialId: string,
    input: {
      materialRevisionId: string;
      exerciseVersionId?: string;
      exerciseExpectedVersion?: number;
      processingOptions?: MaterialProcessingOptions;
    },
  ): Promise<JobCreated>;
  createExercise(
    input: CreateExerciseInput,
  ): Promise<DraftExerciseResult & { exerciseVersionId: string; exerciseId: string }>;
  getExercise(id: string): Promise<ExerciseDetailView>;
  forkExercise(id: string): Promise<DraftExerciseResult>;
  updateExercise(
    id: string,
    expectedVersion: number,
    input: UpdateExerciseInput,
  ): Promise<DraftExerciseResult>;
  rebaseExercise(
    id: string,
    expectedVersion: number,
    input: UpdateExerciseInput,
  ): Promise<DraftExerciseResult>;
  publishExercise(
    id: string,
    expectedVersion: number,
  ): Promise<import('@listening/contracts').ExerciseVersion>;
  discardExercise(
    id: string,
    expectedVersion: number,
  ): Promise<import('@listening/contracts').ExerciseVersion>;
  listSources(): Promise<SourceMetadata[]>;
  listCandidates(sourceId: string): Promise<Candidate[]>;
  refreshCandidates(sourceId: string): Promise<JobCreated>;
  importCandidate(
    sourceId: string,
    candidateId: string,
    collectionId?: string | null,
  ): Promise<JobCreated>;
  listSessions(): Promise<SessionSummary[]>;
  startSession(exerciseVersionId: string): Promise<import('@listening/contracts').SessionDetail>;
  getSession(
    id: string,
  ): Promise<import('@listening/contracts').SessionDetail & { mediaId?: string }>;
  saveDraft(input: import('@listening/contracts').SaveSessionDraftInput): Promise<SessionDraft>;
  submitAttempt(input: {
    sessionId: string;
    segmentId: string;
    submissionId: string;
    answersByBlank: Record<string, string>;
    skippedBlankIds?: string[];
  }): Promise<SubmitAttemptResult>;
  correctAttempt(
    input: CorrectAttemptInput,
  ): Promise<import('@listening/contracts').AttemptCorrection>;
  listErrors(attemptId?: string): Promise<ErrorDetail[]>;
  updateErrorAnalysis(
    id: string,
    input: {
      expectedVersion: number;
      lexicalKey?: string | null;
      formLabels?: NonNullable<ErrorDetail['analysis']>['formLabels'];
      causeLabels?: NonNullable<ErrorDetail['analysis']>['causeLabels'];
    },
  ): Promise<void>;
  invalidateAttempt(attemptId: string, reason: string): Promise<void>;
  listErrorGroups(): Promise<ErrorGroup[]>;
  deleteError(id: string): Promise<void>;
  getErrorGroup(id: string): Promise<ErrorGroup & { observations: ErrorDetail[] }>;
  getDueReviews(limit?: number, cardIds?: string[]): Promise<DueReviewItem[]>;
  getLearningItems(): Promise<import('@listening/contracts').LearningItem[]>;
  createLearningItem(input: CreateLearningItemInput): Promise<LearningItem>;
  updateLearningItem(
    id: string,
    input: { expectedVersion: number; favorite?: boolean; paused?: boolean },
  ): Promise<LearningItem>;
  submitReviewAnswer(
    cardId: string,
    input: { expectedCardVersion: number; submissionId: string; answer: string; skipped?: boolean },
  ): Promise<SubmitReviewAnswerResult>;
  gradeReview(
    cardId: string,
    input: {
      reviewAttemptId: string;
      expectedCardVersion: number;
      submissionId: string;
      rating: ReviewRating;
    },
  ): Promise<{ dueAt: string }>;
  listJobs(): Promise<TaskSummary[]>;
  getJob(id: string): Promise<TaskDetail>;
  retryJob(id: string): Promise<void>;
  cancelJob(id: string): Promise<void>;
  getSettings(): Promise<ServiceSettings>;
  getComponents(statusOnly?: boolean): Promise<ComponentView[]>;
  installComponent(id: ComponentId): Promise<{ jobId: string }>;
  removeComponent(id: ComponentId): Promise<{ removed: true }>;
  updateSettings(value: Record<string, unknown>): Promise<ServiceSettings>;
  createBackup(): Promise<JobCreated>;
  listBackups(): Promise<BackupSummary[]>;
  getBackupDownloadUrl(id: string): string;
  validateRestore(
    file: File,
    signal?: AbortSignal,
  ): Promise<{ restoreId: string; valid: boolean; message?: string }>;
  applyRestore(id: string): Promise<void>;
  getMediaUrl(id: string): string;
  getMediaWaveform(id: string, signal?: AbortSignal): Promise<MediaWaveform>;
}

/** Server-computed peaks (0–255 per bucket) so the waveform never decodes the whole file. */
export interface MediaWaveform {
  version: 1;
  peaksPerSecond: number;
  durationMs: number;
  peaks: number[];
}

const request = <T>(path: string, init?: RequestInit & { timeoutMs?: number }) =>
  defaultTransport.request<T>(path, init);

/** Under the browsers' 64 KB budget for requests that outlive the page. */
const KEEPALIVE_BODY_LIMIT = 60_000;

function json(method: string, value?: unknown): RequestInit {
  return { method, ...(value === undefined ? {} : { body: JSON.stringify(value) }) };
}

function collectionUpload(
  method: 'POST' | 'PATCH',
  input: CreateShelfInput,
  image?: File,
): RequestInit {
  if (!image) return json(method, input);
  const body = new FormData();
  body.set('collection', JSON.stringify(input));
  body.set('cover', image);
  return { method, body };
}

function items<T>(value: PageResult<T> | T[]): T[] {
  return Array.isArray(value) ? value : value.items;
}

export const httpApi: ListeningApi = {
  ...createLocalSpeechApi((path, init) => request(path, init)),
  ...createModelSettingsApi((path, init) => request(path, init)),
  ...createStudyCalendarApi((path, init) => request(path, init)),
  async createLocalImportTask(input) {
    const body = new FormData();
    body.set('title', input.title);
    if (input.language !== undefined) body.set('language', input.language);
    body.set('format', input.format);
    body.set('autoStart', String(input.autoStart));
    if (input.media) body.set(input.mediaKind, input.media);
    if (input.document) body.set('document', input.document);
    if (input.text !== undefined) body.set('text', input.text);
    if (input.expectedVersion !== undefined)
      body.set('expectedVersion', String(input.expectedVersion));
    if (input.removeMedia) body.set('removeMedia', 'true');
    if (input.removeDocument) body.set('removeDocument', 'true');
    if (input.examPackPath !== undefined) body.set('examPackPath', input.examPackPath);
    if (input.collectionId !== undefined) body.set('collectionId', input.collectionId ?? '');
    if (input.importRuleId !== undefined) body.set('importRuleId', input.importRuleId ?? '');
    if (input.importOverrides !== undefined)
      body.set('importOverrides', JSON.stringify(input.importOverrides));
    return request(
      '/imports/local' + (input.taskId ? '/' + encodeURIComponent(input.taskId) : ''),
      { method: 'POST', body },
    );
  },
  deleteError: (id) => request('/errors/' + encodeURIComponent(id), { method: 'DELETE' }),
  listParserRules: () => request('/parser-rules'),
  saveParserRule: (rule, expectedVersion) =>
    request('/parser-rules/' + encodeURIComponent(rule.id), json('PUT', { rule, expectedVersion })),
  setParserRuleEnabled: (id, enabled) =>
    request('/parser-rules/' + encodeURIComponent(id), json('PATCH', { enabled })),
  async deleteParserRule(id) {
    await request('/parser-rules/' + encodeURIComponent(id), json('DELETE'));
  },
  importParserRules: (bundle) => request('/parser-rules/import', json('POST', bundle)),
  exportParserRules: () => request('/parser-rules/export'),
  previewUrl: (input, signal) => request('/imports/preview', { ...json('POST', input), signal }),
  importUrl: (input) => request('/imports/url', json('POST', input)),
  importOcr: (input) => {
    const body = new FormData();
    if (input.document) body.set('document', input.document);
    if (input.url) body.set('url', input.url);
    if (input.title) body.set('title', input.title);
    if (input.language) body.set('language', input.language);
    if (input.parseMode) body.set('parseMode', input.parseMode);
    if (input.collectionId !== undefined) body.set('collectionId', input.collectionId ?? '');
    return request('/imports/ocr', { method: 'POST', body });
  },

  listShelves: () => request('/collections'),
  getShelf: (id) => request('/collections/' + encodeURIComponent(id)),
  createShelf: (input, coverFile) =>
    request('/collections', collectionUpload('POST', input, coverFile)),
  updateShelf: (id, input, coverFile) =>
    request('/collections/' + encodeURIComponent(id), collectionUpload('PATCH', input, coverFile)),
  async removeShelf(id, expectedVersion) {
    await request('/bookshelves/' + encodeURIComponent(id), json('DELETE', { expectedVersion }));
  },
  listLibraryMaterials: () => request('/library/materials'),
  addShelfEntry: (id, input) =>
    request('/bookshelves/' + encodeURIComponent(id) + '/entries', json('POST', input)),
  updateShelfEntry: (id, entryId, input) =>
    request(
      '/bookshelves/' + encodeURIComponent(id) + '/entries/' + encodeURIComponent(entryId),
      json('PATCH', input),
    ),
  removeShelfEntry: (id, entryId, expectedVersion) =>
    request(
      '/bookshelves/' + encodeURIComponent(id) + '/entries/' + encodeURIComponent(entryId),
      json('DELETE', { expectedVersion }),
    ),
  startShelfEntry: (id, entryId, expectedExerciseVersionId) =>
    request(
      '/bookshelves/' +
        encodeURIComponent(id) +
        '/entries/' +
        encodeURIComponent(entryId) +
        '/start',
      json('POST', { expectedExerciseVersionId }),
    ),
  getPlanSettings: () => request('/daily-plan/settings'),
  updatePlanSettings: (input) => request('/daily-plan/settings', json('PATCH', input)),
  getTodayPlan: () => request('/daily-plan/today'),
  generateTodayPlan: (input) => request('/daily-plan/today', json('POST', input ?? {})),
  startPlanTask: (taskId) =>
    request('/daily-plan/today/tasks/' + encodeURIComponent(taskId) + '/start', json('POST', {})),
  submitUnit: (input) =>
    request('/sessions/' + encodeURIComponent(input.sessionId) + '/submit', json('POST', input)),
  getStats: () => request('/stats'),
  getClozeLevel: () => request('/learning/cloze-level'),
  async listMaterials(query = '') {
    const suffix = query ? '?q=' + encodeURIComponent(query) : '';
    return items(
      await request<PageResult<MaterialListItem> | MaterialListItem[]>('/materials' + suffix),
    );
  },
  getMaterial: (id, revisionId) =>
    request(
      '/materials/' +
        encodeURIComponent(id) +
        (revisionId ? '?revisionId=' + encodeURIComponent(revisionId) : ''),
    ),
  updateMaterial: (id, input) =>
    request('/materials/' + encodeURIComponent(id), json('PATCH', input)),
  async attachMaterialAudio(materialId, file, revisionId) {
    const body = new FormData();
    body.set('audio', file);
    await request('/materials/' + encodeURIComponent(materialId) + '/media', {
      method: 'POST',
      body,
    });
    return httpApi.getMaterial(materialId, revisionId);
  },
  speakText: (input, signal) =>
    defaultTransport.requestAudio('/tts/speak', { ...json('POST', input), signal }),
  speakReview: (cardId, signal) =>
    defaultTransport.requestAudio('/reviews/' + encodeURIComponent(cardId) + '/speak', {
      ...json('POST', {}),
      signal,
    }),
  synthesizeMaterialAudio: (id, input, signal) =>
    request('/materials/' + encodeURIComponent(id) + '/tts', {
      ...json('POST', input ?? {}),
      signal,
      timeoutMs: 11 * 60_000,
    }),
  async importMaterial(input) {
    const body = new FormData();
    if (input.audio) body.set('audio', input.audio);
    if (input.document) body.set('document', input.document);
    if (input.text) body.set('text', input.text);
    if (input.format) body.set('format', input.format);
    body.set('title', input.title);
    return request('/materials/import', { method: 'POST', body });
  },
  createRevision: (materialId, input) =>
    request('/materials/' + encodeURIComponent(materialId) + '/revisions', json('POST', input)),
  updateRevision: (id, expectedVersion, input) =>
    request('/revisions/' + encodeURIComponent(id), json('PATCH', { expectedVersion, ...input })),
  autosaveRevision: (id, expectedVersion, input, options) => {
    const init = json('POST', { expectedVersion, ...input });
    const keepalive =
      options?.keepalive === true &&
      typeof init.body === 'string' &&
      init.body.length < KEEPALIVE_BODY_LIMIT;
    return request('/revisions/' + encodeURIComponent(id) + '/autosave', { ...init, keepalive });
  },
  publishRevision: (id, expectedVersion) =>
    request('/revisions/' + encodeURIComponent(id) + '/publish', json('POST', { expectedVersion })),
  alignMaterial: (materialId, input) =>
    request('/materials/' + encodeURIComponent(materialId) + '/align', {
      ...json('POST', input),
      signal: AbortSignal.timeout(15_000),
    }),
  transcribeExcerpt: (materialId, input) =>
    request(
      '/materials/' + encodeURIComponent(materialId) + '/transcription-preview',
      json('POST', input),
    ),
  processMaterial: (materialId, input) =>
    request('/materials/' + encodeURIComponent(materialId) + '/process', json('POST', input)),
  generateExercise: (materialId, input) =>
    request('/materials/' + encodeURIComponent(materialId) + '/generate', json('POST', input)),
  createExercise: (input) => request('/exercises', json('POST', input)),
  getExercise: (id) => request('/exercises/' + encodeURIComponent(id)),
  forkExercise: (id) => request('/exercises/' + encodeURIComponent(id) + '/fork', json('POST', {})),
  updateExercise: (id, expectedVersion, input) =>
    request('/exercises/' + encodeURIComponent(id), json('PATCH', { expectedVersion, ...input })),
  rebaseExercise: (id, expectedVersion, input) =>
    request(
      '/exercises/' + encodeURIComponent(id) + '/rebase',
      json('POST', { expectedVersion, ...input }),
    ),
  publishExercise: (id, expectedVersion) =>
    request('/exercises/' + encodeURIComponent(id) + '/publish', json('POST', { expectedVersion })),
  discardExercise: (id, expectedVersion) =>
    request('/exercises/' + encodeURIComponent(id) + '/discard', json('POST', { expectedVersion })),
  listSources: () => request('/sources'),
  async listCandidates(sourceId) {
    return items(
      await request<PageResult<Candidate> | Candidate[]>(
        '/sources/' + encodeURIComponent(sourceId) + '/candidates',
      ),
    );
  },
  refreshCandidates: (sourceId) =>
    request('/sources/' + encodeURIComponent(sourceId) + '/refresh', json('POST')),
  importCandidate: (sourceId, candidateId, collectionId) =>
    request(
      '/sources/' + encodeURIComponent(sourceId) + '/import',
      json('POST', { sourceItemId: candidateId, collectionId }),
    ),
  async listSessions() {
    return items(await request<PageResult<SessionSummary> | SessionSummary[]>('/sessions'));
  },
  startSession: (exerciseVersionId) => request('/sessions', json('POST', { exerciseVersionId })),
  getSession: (id) => request('/sessions/' + encodeURIComponent(id)),
  saveDraft: (input) =>
    request('/sessions/' + encodeURIComponent(input.sessionId) + '/draft', json('PATCH', input)),
  submitAttempt: (input) =>
    request('/sessions/' + encodeURIComponent(input.sessionId) + '/attempts', json('POST', input)),
  correctAttempt: (input) =>
    request(
      '/attempts/' + encodeURIComponent(input.attemptId) + '/corrections',
      json('POST', {
        submissionId: input.submissionId,
        answersByBlank: input.answersByBlank,
        analysisUpdates: input.analysisUpdates,
      }),
    ),
  async listErrors(attemptId) {
    return items(
      await request<PageResult<ErrorDetail> | ErrorDetail[]>(
        '/errors' + (attemptId ? '?limit=500&attemptId=' + encodeURIComponent(attemptId) : ''),
      ),
    );
  },
  async updateErrorAnalysis(id, input) {
    await request('/errors/' + encodeURIComponent(id) + '/analysis', json('PATCH', input));
  },
  async invalidateAttempt(attemptId, reason) {
    await request(
      '/attempts/' + encodeURIComponent(attemptId) + '/invalidate',
      json('POST', { reason }),
    );
  },
  async listErrorGroups() {
    return items(await request<PageResult<ErrorGroup> | ErrorGroup[]>('/error-groups'));
  },
  getErrorGroup: (id) => request('/error-groups/' + encodeURIComponent(id)),
  async getDueReviews(limit = 20, cardIds) {
    return items(
      await request<PageResult<DueReviewItem> | DueReviewItem[]>(
        '/reviews/due?limit=' +
          encodeURIComponent(String(limit)) +
          (cardIds?.length ? '&cards=' + encodeURIComponent(cardIds.join(',')) : ''),
      ),
    );
  },
  async getLearningItems() {
    return items(
      await request<
        | PageResult<import('@listening/contracts').LearningItem>
        | import('@listening/contracts').LearningItem[]
      >('/learning-items'),
    );
  },
  createLearningItem: (input) => request('/learning-items', json('POST', input)),
  updateLearningItem: (id, input) =>
    request('/learning-items/' + encodeURIComponent(id), json('PATCH', input)),
  submitReviewAnswer: (cardId, input) =>
    request('/reviews/' + encodeURIComponent(cardId) + '/attempts', json('POST', input)),
  gradeReview: (cardId, input) =>
    request('/reviews/' + encodeURIComponent(cardId) + '/grade', json('POST', input)),
  async listJobs() {
    return request<TaskSummary[]>('/jobs');
  },
  getJob: (id) => request('/jobs/' + encodeURIComponent(id)),
  async retryJob(id) {
    await request('/jobs/' + encodeURIComponent(id) + '/retry', json('POST'));
  },
  async cancelJob(id) {
    await request('/jobs/' + encodeURIComponent(id) + '/cancel', json('POST'));
  },
  getSettings: () => request('/settings'),
  getComponents: (statusOnly) => request('/components' + (statusOnly ? '?status=1' : '')),
  installComponent: (id) => request('/components/' + id + '/install', json('POST')),
  removeComponent: (id) => request('/components/' + id, json('DELETE')),
  updateSettings: (value) => request('/settings', json('PATCH', value)),
  createBackup: () => request('/backups', json('POST')),
  async listBackups() {
    return items(await request<PageResult<BackupSummary> | BackupSummary[]>('/backups'));
  },
  getBackupDownloadUrl: (id) =>
    defaultTransport.resolveApiUrl('/backups/' + encodeURIComponent(id) + '/download'),
  async validateRestore(file, signal) {
    const body = new FormData();
    body.set('backup', file);
    return request('/restores/validate', { method: 'POST', body, signal });
  },
  async applyRestore(id) {
    await request('/restores/' + encodeURIComponent(id) + '/apply', json('POST'));
  },
  getMediaUrl: (id) => defaultTransport.resolveMediaUrl(id),
  getMediaWaveform: (id, signal) =>
    request('/media/' + encodeURIComponent(id) + '/waveform', { signal, timeoutMs: 135_000 }),
};
