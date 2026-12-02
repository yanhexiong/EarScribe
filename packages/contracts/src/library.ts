import type { EntityId, IsoDateTime } from './common.js';

/** Published revision references are pinned; later editing never replaces learning evidence. */
export type ShelfKind = 'book' | 'program' | 'collection';
export const COLLECTION_CATEGORIES = [
  'corpus',
  'creator_video',
  'book',
  'exam_course',
  'podcast',
  'custom',
] as const;
export type CollectionCategory = (typeof COLLECTION_CATEGORIES)[number];
export const COLLECTION_COVER_STYLES = ['auto', 'lines', 'blocks', 'type'] as const;
export type CollectionCoverStyle = (typeof COLLECTION_COVER_STYLES)[number];
export type CollectionCover =
  { mode: 'generated'; style: CollectionCoverStyle } | { mode: 'custom'; mediaId: EntityId };

export interface Bookshelf {
  id: EntityId;
  learnerId: EntityId;
  title: string;
  kind: ShelfKind;
  /** Legacy rows derive these fields from kind until edited. */
  category?: CollectionCategory;
  cover?: CollectionCover;
  description: string;
  version: number;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
export interface ShelfEntry {
  id: EntityId;
  shelfId: EntityId;
  parentId: EntityId | null;
  position: number;
  title: string;
  kind: 'section' | 'unit';
  materialRevisionId: EntityId | null;
  /** The unpublished material selected on import. The first publication pins its revision. */
  importedMaterialId?: EntityId;
  exerciseVersionId: EntityId | null;
  createdAt: IsoDateTime;
}
export interface ShelfEntryView extends ShelfEntry {
  materialId: EntityId | null;
  estimatedMinutes: number;
  availability: 'section' | 'ready' | 'needs_exercise' | 'pending_publication' | 'unavailable';
  completed: boolean;
  activeSessionId: EntityId | null;
}
export interface BookshelfSummary extends Bookshelf {
  category: CollectionCategory;
  cover: CollectionCover;
  unitCount: number;
  readyUnitCount: number;
  completedUnitCount: number;
}
export interface BookshelfDetail {
  shelf: BookshelfSummary;
  entries: ShelfEntryView[];
}
export interface LibraryMaterialOption {
  materialId: EntityId;
  materialTitle: string;
  revisionId: EntityId;
  revisionNumber: number;
  exercises: Array<{ id: EntityId; title: string }>;
}
export interface CreateShelfInput {
  title: string;
  kind?: ShelfKind;
  category?: CollectionCategory;
  cover?: CollectionCover;
  description?: string;
}
export interface AddShelfEntryInput {
  expectedVersion: number;
  parentId?: EntityId | null;
  title: string;
  kind: 'section' | 'unit';
  materialRevisionId?: EntityId;
  exerciseVersionId?: EntityId;
}
export interface UpdateShelfEntryInput {
  expectedVersion: number;
  title?: string;
  parentId?: EntityId | null;
  position?: number;
  exerciseVersionId?: EntityId | null;
}
export const WORKLOAD_PRESETS = ['light', 'standard', 'intensive', 'custom'] as const;
export type WorkloadPreset = (typeof WORKLOAD_PRESETS)[number];
export const DAILY_REVIEW_MAX = 180;
export const DAILY_DICTATION_MAX = 30;
export const WORKLOAD_DEFAULTS = {
  light: { dailyReviewCount: 5, dailyDictationCount: 1 },
  standard: { dailyReviewCount: 10, dailyDictationCount: 2 },
  intensive: { dailyReviewCount: 20, dailyDictationCount: 3 },
} as const;

interface LegacyPlanSettings {
  version: number;
  dailyMinutes: number;
  /** Empty selects all current shelves. */
  shelfIds: EntityId[];
  includeReviews: boolean;
  /** Older stored preferences inherit priority when the field is absent. */
  prioritizeOverdueErrors?: boolean;
}
export interface DailyPlanSettings extends LegacyPlanSettings {
  prioritizeOverdueErrors: boolean;
  workloadPreset: WorkloadPreset;
  dailyReviewCount: number;
  dailyDictationCount: number;
}
export type UpdateDailyPlanSettingsInput = Partial<Omit<DailyPlanSettings, 'version'>> & {
  expectedVersion: number;
};
export interface DailyPlanTask {
  id: EntityId;
  kind: 'study' | 'review';
  title: string;
  shelfId: EntityId | null;
  entryId: EntityId | null;
  exerciseVersionId: EntityId | null;
  reviewCardId: EntityId | null;
  /** Review completion must correspond to this scheduled card version. */
  reviewCardVersion: number | null;
  estimatedMinutes: number;
}
export interface DailyPlan {
  id: EntityId;
  learnerId: EntityId;
  date: string;
  version: number;
  targetMinutes: number;
  settingsVersion?: number;
  tasks: DailyPlanTask[];
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
export interface DailyPlanTaskView extends DailyPlanTask {
  status: 'pending' | 'in_progress' | 'completed' | 'unavailable';
  sessionId: EntityId | null;
}
export interface DailyPlanView extends Omit<DailyPlan, 'tasks'> {
  tasks: DailyPlanTaskView[];
  estimatedMinutes: number;
  completedCount: number;
}
export interface LibraryState {
  shelves: Bookshelf[];
  entries: ShelfEntry[];
  settings: Record<EntityId, LegacyPlanSettings | DailyPlanSettings>;
  plans: DailyPlan[];
}
export interface LibraryApplicationPort {
  listShelves(): BookshelfSummary[];
  getShelf(id: EntityId): BookshelfDetail;
  createShelf(input: CreateShelfInput): BookshelfDetail;
  updateShelf(id: EntityId, input: CreateShelfInput & { expectedVersion: number }): BookshelfDetail;
  attachImportedMaterial(
    shelfId: EntityId,
    materialId: EntityId,
    sections?: readonly string[],
  ): void;
  removeShelf(id: EntityId, expectedVersion: number): void;
  listMaterialOptions(): LibraryMaterialOption[];
  addEntry(shelfId: EntityId, input: AddShelfEntryInput): BookshelfDetail;
  updateEntry(shelfId: EntityId, entryId: EntityId, input: UpdateShelfEntryInput): BookshelfDetail;
  removeEntry(shelfId: EntityId, entryId: EntityId, expectedVersion: number): BookshelfDetail;
  getPlanSettings(): DailyPlanSettings;
  updatePlanSettings(input: UpdateDailyPlanSettingsInput): DailyPlanSettings;
  getTodayPlan(): DailyPlanView;
  generateTodayPlan(input?: { regenerate?: boolean; expectedVersion?: number }): DailyPlanView;
  /** Returns a published exercise to resume/start. Adapters manage the study-session command. */
  getStudyTarget(
    shelfId: EntityId,
    entryId: EntityId,
  ): { exerciseVersionId: EntityId; activeSessionId: EntityId | null };
}
