import {
  editableFromSegment,
  needsTimingConfirmation,
  revisionSegmentInputs,
} from './revision-segment-inputs';
import { exerciseBlankInputs } from './material-exercise-persistence';
import type { ExerciseVersion, MaterialDetail, UpdateExerciseInput } from '@listening/contracts';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import type { ListeningApi } from '../api/http-api';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import { type ResolvedSegmentTiming } from '../lib/segment-timing';
interface ActionContext {
  detail: MaterialDetail | null;
  translationDraftsRef: RefObject<Record<string, string>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<string>>;
  translationAwaitRef: RefObject<() => Promise<boolean>>;
  resolvedSegments: ResolvedSegmentTiming<EditableSegment>[];
  segmentsHaveUnsavedChanges: () => boolean;
  api: ListeningApi;
  setDetail: Dispatch<SetStateAction<MaterialDetail | null>>;
  setSavedVersion: Dispatch<SetStateAction<string | null>>;
  syncSavedRevisionLocation: (
    savedRevisionId: string,
    segmentId?: string,
    exerciseId?: string,
    preview?: boolean,
  ) => void;
  activeSegmentId: string;
  blanks: LocalBlank[];
  draftExercise: ExerciseVersion | null;
  segments: EditableSegment[];
  materialId: string;
  pendingRevisionWriteRef: RefObject<{ inputKey: string; revisionId: string } | null>;
  title: string;
  persistDraftBlanks: (
    currentDetail: MaterialDetail,
    currentBlanks: LocalBlank[],
    currentExercise: ExerciseVersion | null,
  ) => Promise<ExerciseVersion | null>;
  setDraftExercise: Dispatch<SetStateAction<ExerciseVersion | null>>;
  setSegments: Dispatch<SetStateAction<EditableSegment[]>>;
  setBlanks: Dispatch<SetStateAction<LocalBlank[]>>;
  setActiveSegmentId: Dispatch<SetStateAction<string>>;
  setProcessingRevision: Dispatch<SetStateAction<string | null | undefined>>;
  translationCommitRef: RefObject<() => void>;
  setSearchParams: SetURLSearchParams;
  skipLoadKeyRef: RefObject<string | null>;
}
export async function saveMaterialRevision(
  context: ActionContext,
  publishAfterSave = false,
  syncLocation = true,
  confirmedSegmentIds: readonly string[] = [],
) {
  const confirmed = new Set(confirmedSegmentIds);
  const {
    detail,
    translationDraftsRef,
    setBusy,
    setError,
    setNotice,
    translationAwaitRef,
    resolvedSegments,
    segmentsHaveUnsavedChanges,
    api,
    setDetail,
    setSavedVersion,
    syncSavedRevisionLocation,
    activeSegmentId,
    blanks,
    draftExercise,
    segments,
    materialId,
    pendingRevisionWriteRef,
    title,
    persistDraftBlanks,
    setDraftExercise,
    setSegments,
    setBlanks,
    setActiveSegmentId,
    setProcessingRevision,
    translationCommitRef,
    setSearchParams,
    skipLoadKeyRef,
  } = context;

  if (!detail) return null;
  const translationDraftsForSave = { ...translationDraftsRef.current };
  setBusy(true);
  setError('');
  setNotice('');
  try {
    if (!(await translationAwaitRef.current())) {
      setError('有句子译文正在保存或发生冲突，请处理译文提示后再继续。');
      return null;
    }
    const revision = detail.revision;
    const needsPublishConfirmation =
      publishAfterSave &&
      resolvedSegments.some((segment) =>
        needsTimingConfirmation(segment, detail.material.durationMs),
      );
    const hasContentChanges =
      segmentsHaveUnsavedChanges() || needsPublishConfirmation || confirmed.size > 0;
    if (revision && !hasContentChanges) {
      let unchanged = detail;
      if (publishAfterSave && revision.status !== 'ready') {
        unchanged = await api.publishRevision(revision.id, revision.version);
      }
      setDetail(unchanged);
      setSavedVersion(revision.id);
      if (syncLocation) syncSavedRevisionLocation(revision.id, activeSegmentId);
      setNotice(publishAfterSave ? '原文与时间定位已发布。' : '原文草稿已保存。');
      return {
        revisionId: revision.id,
        segments: unchanged.segments,
        published: unchanged.revision?.status === 'ready',
        detail: unchanged,
        blanks,
        exerciseVersion: draftExercise,
      };
    }
    const newSegments = revisionSegmentInputs(resolvedSegments, detail.material.durationMs, {
      confirmed,
      publishAfterSave,
      translations: translationDraftsForSave,
    });
    const correctedText = segments.map((segment) => segment.text).join('\n');
    let nextRevisionId: string;
    const inputKey = JSON.stringify({
      materialId,
      revisionId: revision?.id,
      version: revision?.version,
      correctedText,
      segments: newSegments,
    });
    const pendingWrite = pendingRevisionWriteRef.current;
    const referenced =
      revision &&
      (draftExercise?.materialRevisionId === revision.id ||
        detail.exercises.some((entry) =>
          entry.versions.some((version) => version.materialRevisionId === revision.id),
        ));
    if (pendingWrite?.inputKey === inputKey) {
      nextRevisionId = pendingWrite.revisionId;
    } else if (
      revision &&
      (revision.status === 'draft' || revision.status === 'needs_review') &&
      !referenced
    ) {
      const updated = await api.updateRevision(revision.id, revision.version, {
        correctedText,
        segments: newSegments,
        status: 'needs_review',
      });
      nextRevisionId = updated.id;
    } else {
      const created = await api.createRevision(detail.material.id, {
        correctedText,
        transcriptKind: 'edited',
        status: 'needs_review',
        segments: newSegments,
      });
      nextRevisionId = created.id;
    }
    pendingRevisionWriteRef.current = { inputKey, revisionId: nextRevisionId };
    let refreshed = await api.getMaterial(materialId, nextRevisionId);
    const segmentMap = new Map<string, string>();
    segments.forEach((segment, index) => {
      const newSegment = refreshed.segments[index];
      if (newSegment) segmentMap.set(segment.id, newSegment.id);
    });
    const activeSegment =
      segmentMap.get(activeSegmentId) ||
      refreshed.segments.find((segment) => !segment.metadata)?.id ||
      '';
    const exercisableSegmentIds = new Set(
      refreshed.segments
        .filter((segment) => !segment.metadata && !segment.excludedFromExercises)
        .map((segment) => segment.id),
    );
    const remappedBlanks = blanks
      .map((blank) => ({
        ...blank,
        segmentId: segmentMap.get(blank.segmentId) || blank.segmentId,
      }))
      .filter((blank) => exercisableSegmentIds.has(blank.segmentId));

    let rebasedExercise: ExerciseVersion | undefined;
    if (
      draftExercise &&
      remappedBlanks.length > 0 &&
      draftExercise.status !== 'ready' &&
      draftExercise.status !== 'archived'
    ) {
      const mappedBlanks = remappedBlanks.filter((blank) =>
        refreshed.segments.some((segment) => segment.id === blank.segmentId),
      );
      const activeIds = Array.from(new Set(mappedBlanks.map((blank) => blank.segmentId)));
      const previousExercise = await api.getExercise(draftExercise.id);
      const oldSegmentIds = new Map(
        Array.from(segmentMap, ([oldId, newId]) => [newId, oldId] as const),
      );
      const update: UpdateExerciseInput = {
        materialRevisionId: nextRevisionId,
        title: title.trim() || detail.material.title + ' · 听写',
        mode: draftExercise.mode,
        segmentIds: activeIds,
        blanks: exerciseBlankInputs(
          mappedBlanks,
          previousExercise.blanks,
          (segmentId) => oldSegmentIds.get(segmentId) || segmentId,
        ),
        generationSettings: draftExercise.generationSettings,
        status: 'draft',
      };
      const rebased = await api.rebaseExercise(draftExercise.id, draftExercise.version, update);
      rebasedExercise = rebased.exerciseVersion;
    }

    if (draftExercise?.status === 'ready' || draftExercise?.status === 'archived') {
      rebasedExercise =
        (await persistDraftBlanks(refreshed, remappedBlanks, draftExercise)) ?? undefined;
    }
    if (draftExercise && remappedBlanks.length === 0) {
      // Keep the old exercise on its old revision while repairing the new transcript.
      setDraftExercise(null);
    }
    if (rebasedExercise) {
      setDraftExercise(rebasedExercise);
      refreshed = {
        ...refreshed,
        exercises: refreshed.exercises.map((entry) => ({
          ...entry,
          versions: entry.versions.map((version) =>
            version.id === rebasedExercise!.id ? rebasedExercise! : version,
          ),
        })),
      };
    }
    setSegments(refreshed.segments.map(editableFromSegment));
    setBlanks(remappedBlanks);
    setActiveSegmentId(activeSegment);

    setDetail(refreshed);
    setSavedVersion(nextRevisionId);
    setProcessingRevision(nextRevisionId);
    translationCommitRef.current();
    pendingRevisionWriteRef.current = null;
    if (draftExercise && remappedBlanks.length === 0) {
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          params.delete('exercise');
          params.set('revision', nextRevisionId);
          params.set('segment', activeSegment);
          skipLoadKeyRef.current = [materialId, nextRevisionId, ''].join('|');
          return params;
        },
        { replace: true },
      );
    } else if (syncLocation)
      syncSavedRevisionLocation(nextRevisionId, activeSegment, rebasedExercise?.id);

    let published = false;
    if (publishAfterSave) {
      if (!refreshed.revision) throw new Error('原文版本没有成功建立。');
      refreshed = await api.publishRevision(refreshed.revision.id, refreshed.revision.version);
      setNotice('原文与时间定位已校验并发布。');
      published = true;
    } else {
      setNotice('原文草稿已保存。定位完整后可发布并制作听写练习。');
    }
    setDetail(refreshed);
    setSavedVersion(nextRevisionId);
    return {
      revisionId: nextRevisionId,
      segments: refreshed.segments,
      published,
      detail: refreshed,
      blanks: remappedBlanks,
      exerciseVersion: rebasedExercise,
    };
  } catch (reason) {
    setError(reason instanceof Error ? reason.message : '保存原文失败');
    return null;
  } finally {
    setBusy(false);
  }
}

export type RevisionSaveResult = Awaited<ReturnType<typeof saveMaterialRevision>>;
export type RevisionSaver = (
  publishAfterSave?: boolean,
  syncLocation?: boolean,
  confirmedSegmentIds?: readonly string[],
) => Promise<RevisionSaveResult>;
