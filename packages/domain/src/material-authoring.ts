import type {
  AppState,
  AttachMaterialMediaInput,
  AutosaveRevisionResult,
  CreateRevisionInput,
  DeleteMaterialResult,
  Material,
  MaterialDeletionImpact,
  MaterialDetail,
  MaterialRevision,
  NewMaterialInput,
  NewSegmentInput,
  Segment,
  UpdateMaterialMetadataInput,
  UpdateRevisionInput,
  TranslationImportCue,
  TranslationImportOverwrite,
  TranslationImportTaskOutput,
  TranslationOrigin,
  TranslationImportSnapshot,
} from '@listening/contracts';
import { pinCollectionPublication } from './collection-publication.js';
import { ApplicationContext } from './application-context.js';
import { DomainError, conflict, expectVersion, invalid } from './errors.js';
import { projectMaterialDetail } from './material-projection.js';
import {
  inheritRevisionTranslations,
  makeRevisionSegments,
  updateRevisionSegments,
} from './revision-segments.js';

import {
  requiredText,
  validateMediaDuration,
  validateRevisionForPublish,
  validateSegments,
} from './revision-validation.js';
import {
  mergeSourceCleanupEvidence,
  normalizeEnglishRevisionInput,
} from './source-language-normalization.js';
import { carryTimedTranslations, countExactTranslationCarryover } from './translation-carryover.js';
import {
  applyTranslationImport,
  assertTranslationImportRevisionVersion,
} from './translation-import.js';
export class MaterialAuthoring extends ApplicationContext {
  createMaterial(input: NewMaterialInput): MaterialDetail {
    return this.write(
      (state) => {
        this.requireLearner(state);
        const now = this.now();
        const material: Material = {
          id: this.id('material'),
          learnerId: this.learnerId,
          title: requiredText(input.title, 'title'),
          source: input.source ?? 'manual',
          sourceItemId: input.sourceItemId ?? null,
          sourceUrl: input.sourceUrl ?? null,
          series: input.series ?? null,
          chapter: input.chapter ?? null,
          narrator: input.narrator ?? null,
          language: input.language ?? 'en',
          difficulty: input.difficulty ?? null,
          intendedUse: input.intendedUse ?? 'unknown',
          mediaId: input.mediaId ?? null,
          durationMs: input.durationMs ?? null,
          currentRevisionId: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        };
        validateMediaDuration(material.durationMs);
        state.materials.push(material);

        if (input.initialText !== undefined && input.initialText !== null) {
          const text = input.initialText;
          const segments =
            input.initialSegments ??
            (text.length > 0
              ? [
                  {
                    text,
                    textStartOffset: 0,
                    textEndOffset: text.length,
                    alignmentStatus: 'needs_review' as const,
                  },
                ]
              : []);
          const revision = this.addRevision(
            state,
            material,
            {
              rawText: input.transcriptKind === 'provided' ? text : null,
              transcriptText: input.transcriptKind === 'transcription' ? text : null,
              correctedText: text,
              transcriptKind: input.transcriptKind ?? 'provided',
              status: 'draft',
              segments,
            },
            null,
            input.importBilingualHandling,
          );
          material.currentRevisionId = revision.id;
        }
        return projectMaterialDetail(state, material.id);
      },
      { aggregate: 'creation', learnerId: this.learnerId },
    );
  }

  captureTranslationImportSnapshot(revisionId: string): TranslationImportSnapshot {
    return this.read(
      (state) => {
        const revision = this.revision(state, revisionId);
        this.material(state, revision.materialId);
        const segments = state.segments.filter((segment) => segment.revisionId === revisionId);
        const translations = new Map(
          (state.translations ?? [])
            .filter((item) => item.revisionId === revisionId)
            .map((item) => [item.segmentId, item.version]),
        );
        return {
          revisionId,
          revisionVersion: revision.version,
          translationVersions: Object.fromEntries(
            segments.map((segment) => [segment.id, translations.get(segment.id) ?? null]),
          ),
        };
      },
      { aggregate: 'revision', id: revisionId },
    );
  }

  importRevisionTranslations(
    revisionId: string,
    cues: readonly TranslationImportCue[],
    overwrite: TranslationImportOverwrite,
    origin: TranslationOrigin,
    expectedVersions?: Record<string, number | null>,
    expectedRevisionVersion?: number,
  ): TranslationImportTaskOutput {
    return this.write(
      (state) => {
        const revision = this.revision(state, revisionId);
        this.material(state, revision.materialId);
        assertTranslationImportRevisionVersion(expectedRevisionVersion, revision);
        return applyTranslationImport(
          state,
          revision,
          cues,
          overwrite,
          origin,
          expectedVersions,
          this.now(),
        );
      },
      { aggregate: 'revision', id: revisionId },
    );
  }

  createRevision(materialId: string, input: CreateRevisionInput): MaterialRevision {
    return this.write(
      (state) => {
        const material = this.material(state, materialId);
        const parentRevisionId = material.currentRevisionId;
        const revision = this.addRevision(state, material, input, parentRevisionId);
        material.currentRevisionId = revision.id;
        material.updatedAt = this.now();
        return revision;
      },
      { aggregate: 'material', id: materialId },
    );
  }

  attachMaterialMedia(materialId: string, input: AttachMaterialMediaInput): Material {
    return this.write(
      (state) => {
        const material = this.material(state, materialId);
        if (material.mediaId !== null)
          conflict(
            'Media is immutable after it has been attached; create a new material to replace it',
            { entity: 'material', entityId: material.id },
          );
        if (!input.mediaId || !Number.isFinite(input.durationMs) || input.durationMs <= 0) {
          invalid('A media id and positive finite duration are required', {
            entity: 'material',
            entityId: material.id,
          });
        }
        material.mediaId = input.mediaId;
        material.durationMs = input.durationMs;
        material.updatedAt = this.now();
        if (input.alignment) this.attachGeneratedAlignment(state, material, input.alignment);
        return material;
      },
      { aggregate: 'material', id: materialId },
    );
  }

  updateMaterialMetadata(materialId: string, input: UpdateMaterialMetadataInput): MaterialDetail {
    return this.write(
      (state) => {
        const material = this.material(state, materialId);
        if (input.title !== undefined) material.title = requiredText(input.title, 'title');
        for (const key of ['series', 'chapter', 'narrator', 'difficulty'] as const)
          if (input[key] !== undefined) material[key] = input[key]?.trim() || null;
        material.updatedAt = this.now();
        return projectMaterialDetail(state, materialId);
      },
      { aggregate: 'material', id: materialId },
    );
  }

  private attachGeneratedAlignment(
    state: AppState,
    material: Material,
    alignment: NonNullable<AttachMaterialMediaInput['alignment']>,
  ): void {
    const revision = this.revision(state, alignment.revisionId);
    if (
      revision.materialId !== material.id ||
      (alignment.requireCurrentRevision && material.currentRevisionId !== revision.id)
    )
      conflict('文稿版本已变化，请刷新后重新合成音频。', {
        entity: 'material',
        entityId: material.id,
      });
    expectVersion('material_revision', revision.id, alignment.expectedVersion, revision.version);
    const ranges = new Map(alignment.ranges.map((range) => [range.segmentId, range]));
    const segments = state.segments
      .filter((segment) => segment.revisionId === revision.id)
      .sort((a, b) => a.ordinal - b.ordinal);
    let previousEnd = 0;
    for (const segment of segments) {
      const range = ranges.get(segment.id);
      if (!range) continue;
      if (range.startMs < previousEnd || range.endMs > material.durationMs!)
        invalid('语音合成时间轴超出音频范围。', { entity: 'segment', entityId: segment.id });
      previousEnd = range.endMs;
      segment.timeStartMs = range.startMs;
      segment.timeEndMs = range.endMs;
      segment.playbackStartMs = null;
      segment.playbackEndMs = null;
      segment.timingCleared = false;
      segment.alignmentStatus = 'aligned';
      delete segment.alignmentReview;
    }
    validateSegments(revision.correctedText, segments, material.durationMs);
    revision.version++;
  }

  updateRevision(
    revisionId: string,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): MaterialRevision {
    const requestedIds = input.segments.flatMap((segment) => (segment.id ? [segment.id] : []));
    return this.write(
      (state) => {
        const revision = this.revision(state, revisionId);
        this.applyRevisionUpdate(state, revision, expectedVersion, input, false);
        this.material(state, revision.materialId).updatedAt = this.now();
        return revision;
      },
      { aggregate: 'revision', id: revisionId, segmentIds: requestedIds },
    );
  }

  /** A published or exercise-published revision is forked once for the draft autosave path. */
  autosaveRevision(
    revisionId: string,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): AutosaveRevisionResult {
    const requestedIds = input.segments.flatMap((segment) => (segment.id ? [segment.id] : []));
    const materialId = this.autosaveMaterialId(revisionId, requestedIds);
    return this.write(
      (state) => {
        const base = this.revision(state, revisionId);
        expectVersion('material_revision', base.id, expectedVersion, base.version);
        const material = this.material(state, base.materialId);
        const references = state.exerciseVersions.filter(
          (version) => version.materialRevisionId === base.id,
        );
        if (base.status === 'ready' || references.length > 0)
          return this.forkAutosaveRevision(state, material, base, input);
        if (base.status !== 'draft' && base.status !== 'needs_review')
          throw new DomainError(
            'invalid_transition',
            'Only unpublished material revisions can be autosaved',
          );
        this.applyRevisionUpdate(state, base, expectedVersion, input, true);
        material.updatedAt = this.now();
        return { revision: base, segmentIdMap: {}, forked: false };
      },
      { aggregate: 'material', id: materialId },
    );
  }

  private autosaveMaterialId(revisionId: string, requestedIds: readonly string[]): string {
    return this.read(
      (state) => {
        const revision = this.revision(state, revisionId);
        const oldIds = new Set(
          state.segments
            .filter((segment) => segment.revisionId === revisionId)
            .map((segment) => segment.id),
        );
        const allIds = new Set(state.segments.map((segment) => segment.id));
        if (requestedIds.some((id) => allIds.has(id) && !oldIds.has(id)))
          throw new DomainError('validation_error', '句子 ID 已被其他文稿占用。');
        return revision.materialId;
      },
      {
        aggregate: 'revision',
        id: revisionId,
        segmentIds: requestedIds,
      },
    );
  }

  private applyRevisionUpdate(
    state: AppState,
    revision: MaterialRevision,
    expectedVersion: number,
    input: UpdateRevisionInput,
    allowDraftReferences: boolean,
  ): void {
    expectVersion('material_revision', revision.id, expectedVersion, revision.version);
    if (revision.status !== 'draft' && revision.status !== 'needs_review')
      throw new DomainError(
        'invalid_transition',
        'Only unpublished material revisions can be edited',
      );
    const references = state.exerciseVersions.filter(
      (version) => version.materialRevisionId === revision.id,
    );
    if (!allowDraftReferences && references.length)
      conflict(
        'Material revision is already referenced by an exercise; create a new revision instead',
        {
          entity: 'material_revision',
          entityId: revision.id,
        },
      );
    if (allowDraftReferences && references.some((version) => version.status === 'ready'))
      conflict('Published exercises keep their source revision immutable', {
        entity: 'material_revision',
        entityId: revision.id,
        currentVersion: revision.version,
      });

    const oldSegments = state.segments.filter((segment) => segment.revisionId === revision.id);
    const inherited = inheritedTranslationsByOrdinal(state, input.segments, oldSegments);
    const normalized = normalizeEnglishRevisionInput(
      this.material(state, revision.materialId).language,
      { correctedText: input.correctedText, segments: input.segments },
      inherited,
    );
    const requestedIds = normalized.segments.flatMap((segment) => (segment.id ? [segment.id] : []));
    validateSegments(
      normalized.correctedText,
      normalized.segments,
      this.material(state, revision.materialId).durationMs,
    );
    const oldSegmentIds = new Set(oldSegments.map((segment) => segment.id));
    if (new Set(requestedIds).size !== requestedIds.length)
      throw new DomainError('validation_error', '句子 ID 不能重复。');
    const loadedSegmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
    if (requestedIds.some((id) => loadedSegmentsById.has(id) && !oldSegmentIds.has(id)))
      throw new DomainError('validation_error', '句子 ID 已被其他文稿占用。');
    state.segments = state.segments.filter((segment) => segment.revisionId !== revision.id);
    revision.version += 1;
    revision.correctedText = normalized.correctedText;
    if (input.status !== undefined) revision.status = input.status;
    revision.sourceCleanupEvidence = mergeSourceCleanupEvidence(
      revision.sourceCleanupEvidence,
      normalized.evidence,
    );
    const newSegments = updateRevisionSegments(
      revision.id,
      normalized.segments,
      oldSegments,
      () => this.id('segment'),
      () => this.now(),
    );
    inheritRevisionTranslations(
      state,
      oldSegments,
      newSegments,
      normalized.segments,
      this.now(),
      true,
    );
    state.segments.push(...newSegments);
  }

  private forkAutosaveRevision(
    state: AppState,
    material: Material,
    base: MaterialRevision,
    input: UpdateRevisionInput,
  ): AutosaveRevisionResult {
    const existing = state.materialRevisions.find(
      (revision) =>
        revision.parentRevisionId === base.id &&
        revision.transcriptKind === 'edited' &&
        (revision.status === 'draft' || revision.status === 'needs_review'),
    );
    if (existing)
      conflict('此修订已有自动保存草稿，请改为保存到草稿版本', {
        entity: 'material_revision',
        entityId: existing.id,
        workingRevisionId: existing.id,
        currentVersion: existing.version,
      });

    const parentSegments = state.segments.filter((segment) => segment.revisionId === base.id);
    const normalized = normalizeEnglishRevisionInput(
      material.language,
      { correctedText: input.correctedText, segments: input.segments },
      inheritedTranslationsByOrdinal(state, input.segments, parentSegments),
    );
    const forkSegments = inheritAutosaveSegmentFields(state, normalized.segments, parentSegments);
    const revision = this.addRevision(
      state,
      material,
      {
        rawText: base.rawText,
        transcriptText: base.transcriptText,
        correctedText: normalized.correctedText,
        transcriptKind: 'edited',
        status: 'needs_review',
        segments: forkSegments,
      },
      base.id,
    );
    revision.sourceCleanupEvidence = mergeSourceCleanupEvidence(
      base.sourceCleanupEvidence,
      normalized.evidence,
    );
    const createdSegments = state.segments
      .filter((segment) => segment.revisionId === revision.id)
      .sort((left, right) => left.ordinal - right.ordinal);
    const segmentIdMap: Record<string, string> = {};
    forkSegments.forEach((segment, index) => {
      if (segment.id && createdSegments[index])
        segmentIdMap[segment.id] = createdSegments[index]!.id;
    });
    material.currentRevisionId = revision.id;
    material.updatedAt = this.now();
    return { revision, segmentIdMap, forked: true };
  }

  publishRevision(revisionId: string, expectedVersion: number): MaterialDetail {
    return this.write(
      (state) => {
        const revision = this.revision(state, revisionId);
        expectVersion('material_revision', revision.id, expectedVersion, revision.version);
        if (revision.status === 'ready')
          conflict('Material revision is already published', {
            entity: 'material_revision',
            entityId: revision.id,
          });
        if (revision.status === 'archived')
          throw new DomainError(
            'invalid_transition',
            'Archived material revisions cannot be published',
          );
        const material = this.material(state, revision.materialId);
        const revisionSegments = state.segments.filter(
          (segment) => segment.revisionId === revision.id,
        );
        validateRevisionForPublish(material, revision, revisionSegments);
        revision.status = 'ready';
        revision.version += 1;
        revision.publishedAt = this.now();
        material.currentRevisionId = revision.id;
        material.updatedAt = this.now();
        pinCollectionPublication(state, revision, material.updatedAt);
        return projectMaterialDetail(state, material.id);
      },
      {
        aggregate: 'revisions',
        ids: [revisionId],
        includeMaterial: true,
        includeCollectionAssignments: true,
      },
    );
  }

  getMaterialDetail(materialId: string): MaterialDetail {
    return this.read((state) => projectMaterialDetail(state, materialId), {
      aggregate: 'material',
      id: materialId,
    });
  }

  previewMaterialDeletion(materialId: string): MaterialDeletionImpact {
    return this.read(
      (state) => materialDeletionImpact(state, this.learnerMaterial(state, materialId)),
      { aggregate: 'materialDeletion', learnerId: this.learnerId, materialId },
    );
  }

  deleteMaterial(materialId: string): DeleteMaterialResult {
    return this.write(
      (state) => {
        const material = this.learnerMaterial(state, materialId);
        const impact = materialDeletionImpact(state, material);
        if (material.archivedAt)
          return {
            materialId: material.id,
            archivedAt: material.archivedAt,
            alreadyDeleted: true,
            impact,
          };

        const archivedAt = this.now();
        material.archivedAt = archivedAt;
        material.updatedAt = archivedAt;

        const exerciseIds = new Set(
          state.exercises
            .filter((exercise) => exercise.materialId === material.id)
            .map((item) => item.id),
        );
        const exerciseVersionIds = new Set(
          state.exerciseVersions
            .filter((version) => exerciseIds.has(version.exerciseId))
            .map((version) => version.id),
        );
        for (const session of state.sessions) {
          if (
            session.learnerId === this.learnerId &&
            exerciseVersionIds.has(session.exerciseVersionId) &&
            session.status === 'in_progress'
          ) {
            session.status = 'abandoned';
            session.version += 1;
          }
        }

        const learningItemIds = new Set(
          state.learningItems
            .filter((item) => exerciseVersionIds.has(item.exerciseVersionId))
            .map((item) => item.id),
        );
        for (const card of state.reviewCards) {
          if (card.learnerId !== this.learnerId || !learningItemIds.has(card.learningItemId))
            continue;
          card.status = 'archived';
          card.archivedAt = archivedAt;
          card.suspensionReason = null;
          card.suspendedFromStatus = null;
          card.version += 1;
          card.updatedAt = archivedAt;
        }

        return { materialId: material.id, archivedAt, alreadyDeleted: false, impact };
      },
      { aggregate: 'materialDeletion', learnerId: this.learnerId, materialId },
    );
  }

  private addRevision(
    state: AppState,
    material: Material,
    input: CreateRevisionInput,
    parentRevisionId: string | null,
    bilingualHandling?: NewMaterialInput['importBilingualHandling'],
  ): MaterialRevision {
    const parentSegments = state.segments.filter(
      (segment) => segment.revisionId === parentRevisionId,
    );
    const normalized = normalizeEnglishRevisionInput(
      material.language,
      { correctedText: input.correctedText, segments: input.segments },
      inheritedTranslationsByOrdinal(state, input.segments, parentSegments),
    );
    if (bilingualHandling === 'source-only') {
      for (const segment of normalized.segments) {
        delete segment.translation;
        delete segment.translationSource;
        delete segment.translationOrigin;
        delete segment.translationNeedsReview;
      }
    }
    if (bilingualHandling === 'preserve') {
      for (const segment of normalized.segments)
        if (segment.translation?.trim()) segment.translationNeedsReview = false;
    }
    validateSegments(normalized.correctedText, normalized.segments, material.durationMs);
    const revisionNumber =
      Math.max(
        0,
        ...state.materialRevisions
          .filter((entry) => entry.materialId === material.id)
          .map((entry) => entry.revisionNumber),
      ) + 1;
    const revision: MaterialRevision = {
      id: this.id('material_revision'),
      materialId: material.id,
      revisionNumber,
      parentRevisionId,
      version: 1,
      rawText: input.rawText ?? null,
      transcriptText: input.transcriptText ?? null,
      correctedText: normalized.correctedText,
      transcriptKind: input.transcriptKind,
      status: input.status ?? 'draft',
      createdAt: this.now(),
      publishedAt: null,
      archivedAt: null,
    };
    revision.sourceCleanupEvidence = mergeSourceCleanupEvidence(
      undefined,
      bilingualHandling === 'source-only'
        ? normalized.evidence.filter((item) => item.action !== 'moved_to_translation')
        : normalized.evidence,
    );
    state.materialRevisions.push(revision);
    const newSegments = this.makeSegments(revision.id, normalized.segments);
    const parentTranslations = state.segments.filter(
      (segment) => segment.revisionId === parentRevisionId,
    );
    if (input.transcriptKind === 'edited' && input.keepTranslations !== false) {
      const exactCarryover = countExactTranslationCarryover(state, parentTranslations, newSegments);
      inheritRevisionTranslations(
        state,
        parentTranslations,
        newSegments,
        normalized.segments,
        this.now(),
      );
      revision.translationCarryover = exactCarryover;
    } else {
      revision.translationCarryover = carryTimedTranslations(
        state,
        parentTranslations,
        newSegments,
        normalized.segments,
        this.now(),
        input.keepTranslations !== false,
      );
    }
    state.segments.push(...newSegments);
    return revision;
  }

  private makeSegments(revisionId: string, inputs: readonly NewSegmentInput[]): Segment[] {
    return makeRevisionSegments(
      revisionId,
      inputs,
      () => this.id('segment'),
      () => this.now(),
    );
  }
}

function inheritedTranslationsByOrdinal(
  state: AppState,
  inputs: readonly (NewSegmentInput & { id?: string })[],
  existing: readonly Segment[],
): Map<number, { text: string; source: 'subtitle' | 'model' | 'user' }> {
  const byId = new Map(existing.map((segment) => [segment.id, segment]));
  const used = new Set<string>();
  const result = new Map<number, { text: string; source: 'subtitle' | 'model' | 'user' }>();
  inputs.forEach((input, ordinal) => {
    if (Object.hasOwn(input, 'translation') && input.translationSource !== 'subtitle') return;
    const suppliedId = input.id;
    const candidate =
      (suppliedId ? byId.get(suppliedId) : undefined) ??
      existing.find((segment) => segment.text === input.text && !used.has(segment.id));
    if (!candidate) return;
    used.add(candidate.id);
    const translation = state.translations?.find((entry) => entry.segmentId === candidate.id);
    if (translation?.text.trim())
      result.set(ordinal, { text: translation.text, source: translation.source });
  });
  return result;
}

function inheritAutosaveSegmentFields(
  state: AppState,
  inputs: readonly (NewSegmentInput & { id?: string })[],
  existing: readonly Segment[],
): (NewSegmentInput & { id?: string })[] {
  const existingById = new Map(existing.map((segment) => [segment.id, segment]));
  return inputs.map((input) => {
    const prior = input.id ? existingById.get(input.id) : undefined;
    if (!prior) return input;
    const translation = state.translations?.find((entry) => entry.segmentId === prior.id)?.text;
    const translationWasSent = Object.hasOwn(input, 'translation');
    return {
      ...input,
      ...(input.timeStartMs === undefined ? { timeStartMs: prior.timeStartMs } : {}),
      ...(input.timeEndMs === undefined ? { timeEndMs: prior.timeEndMs } : {}),
      ...(input.playbackStartMs === undefined ? { playbackStartMs: prior.playbackStartMs } : {}),
      ...(input.playbackEndMs === undefined ? { playbackEndMs: prior.playbackEndMs } : {}),
      ...(input.timingCleared === undefined ? { timingCleared: prior.timingCleared } : {}),
      ...(input.alignmentStatus === undefined ? { alignmentStatus: prior.alignmentStatus } : {}),
      ...(input.alignmentReview === undefined && prior.alignmentReview
        ? { alignmentReview: prior.alignmentReview }
        : {}),
      ...(input.excludedFromExercises === undefined
        ? { excludedFromExercises: prior.excludedFromExercises }
        : {}),
      ...(input.metadata === undefined && prior.metadata
        ? { metadata: { ...prior.metadata, value: input.text } }
        : {}),
      ...(!translationWasSent && translation !== undefined ? { translation } : {}),
      ...(input.translationNeedsReview === undefined &&
      (prior.translationNeedsReview || (translation && prior.text !== input.text))
        ? { translationNeedsReview: true }
        : {}),
    };
  });
}

function materialDeletionImpact(state: AppState, material: Material): MaterialDeletionImpact {
  const revisionIds = new Set(
    state.materialRevisions
      .filter((revision) => revision.materialId === material.id)
      .map((revision) => revision.id),
  );
  const exercises = state.exercises.filter((exercise) => exercise.materialId === material.id);
  const exerciseIds = new Set(exercises.map((exercise) => exercise.id));
  const exerciseVersions = state.exerciseVersions.filter((version) =>
    exerciseIds.has(version.exerciseId),
  );
  const exerciseVersionIds = new Set(exerciseVersions.map((version) => version.id));
  const sessions = state.sessions.filter(
    (session) =>
      session.learnerId === material.learnerId && exerciseVersionIds.has(session.exerciseVersionId),
  );
  const attempts = state.attempts.filter(
    (attempt) =>
      attempt.learnerId === material.learnerId && exerciseVersionIds.has(attempt.exerciseVersionId),
  );
  const completedVersionIds = new Set(
    sessions
      .filter((session) => session.status === 'completed')
      .map((session) => session.exerciseVersionId),
  );
  const library = state.library;
  const bookshelfUnitCount =
    library?.entries.filter(
      (entry) =>
        entry.kind === 'unit' &&
        ((entry.materialRevisionId !== null && revisionIds.has(entry.materialRevisionId)) ||
          (entry.exerciseVersionId !== null && exerciseVersionIds.has(entry.exerciseVersionId))),
    ).length ?? 0;
  const pendingPlanTaskCount =
    library?.plans.reduce(
      (count, plan) =>
        count +
        plan.tasks.filter(
          (task) =>
            task.kind === 'study' &&
            task.exerciseVersionId !== null &&
            exerciseVersionIds.has(task.exerciseVersionId) &&
            !completedVersionIds.has(task.exerciseVersionId),
        ).length,
      0,
    ) ?? 0;

  return {
    materialId: material.id,
    title: material.title,
    alreadyDeleted: material.archivedAt !== null,
    exerciseCount: exercises.length,
    exerciseVersionCount: exerciseVersions.length,
    activeSessionCount: sessions.filter((session) => session.status === 'in_progress').length,
    completedSessionCount: sessions.filter((session) => session.status === 'completed').length,
    submittedAttemptCount: attempts.length,
    wrongBlankCount: attempts.reduce((count, attempt) => count + attempt.wrongBlankCount, 0),
    errorObservationCount: state.errorObservations.filter(
      (observation) =>
        observation.learnerId === material.learnerId &&
        observation.context.materialId === material.id,
    ).length,
    bookshelfUnitCount,
    pendingPlanTaskCount,
    mediaId: material.mediaId,
    mediaShared:
      material.mediaId !== null &&
      state.materials.some(
        (candidate) => candidate.id !== material.id && candidate.mediaId === material.mediaId,
      ),
  };
}
