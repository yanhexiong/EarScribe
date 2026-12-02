import type {
  AppState,
  Blank,
  CreateExerciseInput,
  DraftExerciseResult,
  Exercise,
  ExerciseVersion,
  MaterialRevision,
  NewBlankInput,
  UpdateExerciseInput,
} from '@listening/contracts';
import { pinCollectionPublication } from './collection-publication.js';
import { ApplicationContext } from './application-context.js';
import { DomainError, conflict, expectVersion, invalid } from './errors.js';
import { requiredText, validateRevisionForPublish } from './revision-validation.js';
import { normalizeAnswer } from './text-normalization.js';

export class ExerciseAuthoring extends ApplicationContext {
  createExerciseDraft(input: CreateExerciseInput): DraftExerciseResult {
    return this.write(
      (state) => {
        const material = this.material(state, input.materialId);
        const revision = this.revision(state, input.materialRevisionId);
        if (revision.materialId !== material.id || revision.status === 'archived') {
          invalid('Exercise draft must reference an editable revision belonging to the material', {
            entity: 'material_revision',
            entityId: revision.id,
          });
        }
        const exercise: Exercise = {
          id: this.id('exercise'),
          learnerId: this.learnerId,
          materialId: material.id,
          createdAt: this.now(),
          archivedAt: null,
        };
        const version = this.buildExerciseVersion(state, exercise, input, 1, 1);
        state.exercises.push(exercise);
        state.exerciseVersions.push(version);
        const blanks = this.buildBlanks(state, version, input.blanks);
        version.blankIds = blanks.map((blank) => blank.id);
        state.blanks.push(...blanks);
        return { exercise, exerciseVersion: version, blanks };
      },
      { aggregate: 'material', id: input.materialId },
    );
  }

  updateExerciseDraft(
    exerciseVersionId: string,
    expectedVersion: number,
    input: UpdateExerciseInput,
  ): DraftExerciseResult {
    return this.write(
      (state) => {
        const version = this.exerciseVersion(state, exerciseVersionId);
        expectVersion('exercise_version', version.id, expectedVersion, version.version);
        if (version.status === 'ready' || version.status === 'archived') {
          throw new DomainError(
            'invalid_transition',
            'Published exercise versions are immutable; fork a new draft',
            { entity: 'exercise_version', entityId: version.id },
          );
        }
        const exercise = this.exercise(state, version.exerciseId);
        this.material(state, exercise.materialId);
        const revision = this.revision(state, input.materialRevisionId);
        if (revision.materialId !== exercise.materialId || revision.status === 'archived') {
          invalid('Exercise draft must reference an editable revision of its material', {
            entity: 'material_revision',
            entityId: revision.id,
          });
        }
        this.validateExerciseInput(state, revision, input.segmentIds, input.blanks);
        state.blanks = state.blanks.filter((blank) => blank.exerciseVersionId !== version.id);
        version.version += 1;
        version.materialRevisionId = revision.id;
        version.title = requiredText(input.title, 'title');
        version.mode = input.mode;
        version.status = input.status;
        version.segmentIds = [...input.segmentIds];
        version.blankIds = [];
        version.generationSettings = clone(input.generationSettings);
        const blanks = this.buildBlanks(state, version, input.blanks);
        version.blankIds = blanks.map((blank) => blank.id);
        state.blanks.push(...blanks);
        return { exercise, exerciseVersion: version, blanks };
      },
      {
        aggregate: 'exercise',
        id: exerciseVersionId,
        targetRevisionIds: [input.materialRevisionId],
      },
    );
  }

  forkExerciseDraft(exerciseVersionId: string): DraftExerciseResult {
    return this.write(
      (state) => {
        const source = this.exerciseVersion(state, exerciseVersionId);
        if (source.status !== 'ready')
          invalid('Only a published exercise version can be forked', {
            entity: 'exercise_version',
            entityId: source.id,
          });
        const exercise = this.exercise(state, source.exerciseId);
        this.material(state, exercise.materialId);
        const versionNumber =
          Math.max(
            ...state.exerciseVersions
              .filter((item) => item.exerciseId === exercise.id)
              .map((item) => item.versionNumber),
          ) + 1;
        const draft: ExerciseVersion = {
          ...clone(source),
          id: this.id('exercise_version'),
          versionNumber,
          version: 1,
          status: 'draft',
          blankIds: [],
          createdAt: this.now(),
          publishedAt: null,
        };
        const sourceBlanks = source.blankIds.map((id) => this.blank(state, id));
        const blanks = sourceBlanks.map((blank) => ({
          ...clone(blank),
          id: this.id('blank'),
          exerciseVersionId: draft.id,
        }));
        draft.blankIds = blanks.map((blank) => blank.id);
        state.exerciseVersions.push(draft);
        state.blanks.push(...blanks);
        return { exercise, exerciseVersion: draft, blanks };
      },
      { aggregate: 'exercise', id: exerciseVersionId },
    );
  }

  publishExerciseVersion(exerciseVersionId: string, expectedVersion: number): ExerciseVersion {
    return this.write(
      (state) => {
        const version = this.exerciseVersion(state, exerciseVersionId);
        expectVersion('exercise_version', version.id, expectedVersion, version.version);
        if (version.status === 'ready')
          conflict('Exercise version is already published', {
            entity: 'exercise_version',
            entityId: version.id,
          });
        if (version.status === 'archived')
          throw new DomainError(
            'invalid_transition',
            'Archived exercise versions cannot be published',
          );
        const revision = this.revision(state, version.materialRevisionId);
        const material = this.material(state, revision.materialId);
        if (revision.status === 'archived')
          invalid('Archived revisions cannot be published as exercises', {
            entity: 'material_revision',
            entityId: revision.id,
          });
        if (revision.status !== 'ready') {
          const revisionSegments = state.segments.filter(
            (segment) => segment.revisionId === revision.id,
          );
          validateRevisionForPublish(material, revision, revisionSegments);
          revision.status = 'ready';
          revision.version += 1;
          revision.publishedAt = this.now();
          material.currentRevisionId = revision.id;
          material.updatedAt = this.now();
        }
        this.validateExerciseInput(
          state,
          revision,
          version.segmentIds,
          version.blankIds.map((id) => this.blank(state, id)),
        );
        version.status = 'ready';
        version.version += 1;
        version.publishedAt = this.now();
        pinCollectionPublication(state, revision, version.publishedAt, version.id);
        return version;
      },
      {
        aggregate: 'exercise',
        id: exerciseVersionId,
        includeRevisionBody: true,
        includeCollectionAssignments: true,
      },
    );
  }

  discardExerciseDraft(exerciseVersionId: string, expectedVersion: number): ExerciseVersion {
    return this.write(
      (state) => {
        const version = this.exerciseVersion(state, exerciseVersionId);
        expectVersion('exercise_version', version.id, expectedVersion, version.version);
        this.exercise(state, version.exerciseId);
        if (version.status !== 'draft' && version.status !== 'needs_review') {
          throw new DomainError(
            'invalid_transition',
            'Only unpublished exercise drafts can be discarded',
            { entity: 'exercise_version', entityId: version.id },
          );
        }
        version.status = 'archived';
        version.version += 1;
        return version;
      },
      { aggregate: 'exercise', id: exerciseVersionId },
    );
  }

  private buildExerciseVersion(
    state: AppState,
    exercise: Exercise,
    input: CreateExerciseInput,
    versionNumber: number,
    version: number,
  ): ExerciseVersion {
    const revision = this.revision(state, input.materialRevisionId);
    this.validateExerciseInput(state, revision, input.segmentIds, input.blanks);
    return {
      id: this.id('exercise_version'),
      exerciseId: exercise.id,
      versionNumber,
      version,
      materialRevisionId: revision.id,
      title: requiredText(input.title ?? this.material(state, revision.materialId).title, 'title'),
      mode: input.mode ?? 'manual',
      status: input.status ?? 'draft',
      segmentIds: [...input.segmentIds],
      blankIds: [],
      generationSettings: clone(input.generationSettings ?? {}),
      createdAt: this.now(),
      publishedAt: null,
    };
  }

  private buildBlanks(
    state: AppState,
    version: ExerciseVersion,
    inputs: readonly NewBlankInput[],
  ): Blank[] {
    return inputs.map((input) => {
      const segment = this.segment(state, input.segmentId);
      const answer = segment.text.slice(input.startOffset, input.endOffset);
      return {
        id: this.id('blank'),
        exerciseVersionId: version.id,
        segmentId: segment.id,
        startOffset: input.startOffset,
        endOffset: input.endOffset,
        answer,
        acceptedAnswers: [...new Set(input.acceptedAnswers ?? [])],
        targetLemma: input.targetLemma ?? null,
        partOfSpeechHint: input.partOfSpeechHint ?? 'unknown',
        metadataSource: input.metadataSource ?? null,
        ...(input.selection ? { selection: clone(input.selection) } : {}),
      };
    });
  }

  private validateExerciseInput(
    state: AppState,
    revision: MaterialRevision,
    segmentIds: readonly string[],
    blankInputs: readonly (NewBlankInput | Blank)[],
  ): void {
    const selected = new Set(segmentIds);
    if (selected.size === 0 || selected.size !== segmentIds.length)
      invalid('Exercise must select one or more unique segments', { field: 'segmentIds' });
    for (const segmentId of selected) {
      const segment = this.segment(state, segmentId);
      if (segment.revisionId !== revision.id || segment.excludedFromExercises)
        invalid('Exercise segment is not available in the selected revision', {
          entity: 'segment',
          entityId: segment.id,
        });
    }
    if (blankInputs.length === 0)
      invalid('Exercise must contain at least one blank', { field: 'blanks' });
    const grouped = new Map<string, Array<{ startOffset: number; endOffset: number }>>();
    for (const input of blankInputs) {
      const segment = this.segment(state, input.segmentId);
      const blankId = 'id' in input ? input.id : undefined;
      if (!selected.has(segment.id) || segment.revisionId !== revision.id)
        invalid('Blank is outside the selected exercise segments', {
          entity: 'segment',
          entityId: segment.id,
        });
      const answer = segment.text.slice(input.startOffset, input.endOffset);
      if (
        !Number.isInteger(input.startOffset) ||
        !Number.isInteger(input.endOffset) ||
        input.startOffset < 0 ||
        input.endOffset <= input.startOffset ||
        input.endOffset > segment.text.length
      ) {
        invalid('Blank offsets must be a non-empty UTF-16 range inside its segment', {
          entity: 'blank',
          entityId: blankId,
        });
      }
      if (normalizeAnswer(answer) === '')
        invalid('Blank range must contain an answer', { entity: 'blank', entityId: blankId });
      if ('answer' in input && input.answer !== answer)
        invalid('Blank answer must be the exact source text at the specified range', {
          entity: 'blank',
          entityId: blankId,
        });
      const ranges = grouped.get(segment.id) ?? [];
      ranges.push({ startOffset: input.startOffset, endOffset: input.endOffset });
      grouped.set(segment.id, ranges);
    }
    for (const [segmentId, ranges] of grouped) {
      ranges.sort((left, right) => left.startOffset - right.startOffset);
      for (let index = 1; index < ranges.length; index += 1) {
        if (ranges[index].startOffset < ranges[index - 1].endOffset)
          invalid('Blank ranges in a segment cannot overlap', {
            entity: 'segment',
            entityId: segmentId,
          });
      }
    }
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
