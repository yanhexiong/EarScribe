import type { EntityId, IsoDateTime, JsonObject } from './common.js';

export type ExerciseMode = 'comprehensive' | 'vocabulary' | 'listening_discrimination' | 'manual';

export type ExerciseStatus = 'draft' | 'needs_review' | 'ready' | 'archived';

export type PartOfSpeech = 'noun' | 'verb' | 'adjective' | 'adverb' | 'other' | 'unknown';

export type MetadataSource = 'user' | 'source' | 'rule' | 'model';

export interface Exercise {
  id: EntityId;
  learnerId: EntityId;
  materialId: EntityId;
  createdAt: IsoDateTime;
  archivedAt: IsoDateTime | null;
}

export interface ExerciseVersion {
  id: EntityId;
  exerciseId: EntityId;
  versionNumber: number;
  version: number;
  materialRevisionId: EntityId;
  title: string;
  mode: ExerciseMode;
  status: ExerciseStatus;
  segmentIds: EntityId[];
  blankIds: EntityId[];
  generationSettings: JsonObject;
  createdAt: IsoDateTime;
  publishedAt: IsoDateTime | null;
}

export interface ClozeSelection {
  model: string;
  pMiss: number;
  reasons: string[];
  features: Record<string, number>;
}

export interface Blank {
  id: EntityId;
  exerciseVersionId: EntityId;
  segmentId: EntityId;
  /** UTF-16 offsets into Segment.text, matching JavaScript string indexing. */
  startOffset: number;
  endOffset: number;
  answer: string;
  acceptedAnswers: string[];
  targetLemma: string | null;
  partOfSpeechHint: PartOfSpeech;
  metadataSource: MetadataSource | null;
  selection?: ClozeSelection;
}

export interface NewBlankInput {
  segmentId: EntityId;
  startOffset: number;
  endOffset: number;
  answer?: string;
  acceptedAnswers?: string[];
  targetLemma?: string | null;
  partOfSpeechHint?: PartOfSpeech;
  metadataSource?: MetadataSource | null;
  selection?: ClozeSelection;
}

export interface CreateExerciseInput {
  materialId: EntityId;
  materialRevisionId: EntityId;
  title?: string;
  mode?: ExerciseMode;
  segmentIds: EntityId[];
  blanks: NewBlankInput[];
  generationSettings?: JsonObject;
  status?: 'draft' | 'needs_review';
}

export interface UpdateExerciseInput {
  materialRevisionId: EntityId;
  title: string;
  mode: ExerciseMode;
  segmentIds: EntityId[];
  blanks: NewBlankInput[];
  generationSettings: JsonObject;
  status: 'draft' | 'needs_review';
}

export interface DraftExerciseResult {
  exercise: Exercise;
  exerciseVersion: ExerciseVersion;
  blanks: Blank[];
}
