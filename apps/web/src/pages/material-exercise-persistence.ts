import type {
  ClozeSelection,
  ExerciseMode,
  ExerciseVersion,
  MaterialDetail,
} from '@listening/contracts';
import type { EditableTranscriptBlank as LocalBlank } from '../features/transcript-workspace/review-workspace-types';

import type { Dispatch, SetStateAction } from 'react';
import type { ListeningApi } from '../api/http-api';
import type { ExerciseDetailView } from '../api/types';

interface ActionContext {
  api: ListeningApi;
  title: string;
  mode: ExerciseMode;
  setDraftExercise: Dispatch<SetStateAction<ExerciseVersion | null>>;
}
export async function persistMaterialExercise(
  context: ActionContext,
  currentDetail: MaterialDetail,
  currentBlanks: LocalBlank[],
  currentExercise: ExerciseVersion | null,
): Promise<ExerciseVersion | null> {
  const { api, title, mode, setDraftExercise } = context;

  const availableSegments = new Set(
    currentDetail.segments
      .filter((segment) => !segment.excludedFromExercises)
      .map((segment) => segment.id),
  );
  const validBlanks = currentBlanks.filter((blank) => availableSegments.has(blank.segmentId));
  const remoteExercise = currentExercise ? await api.getExercise(currentExercise.id) : null;
  const remotelyEditable =
    remoteExercise &&
    remoteExercise.exerciseVersion.status !== 'ready' &&
    remoteExercise.exerciseVersion.status !== 'archived';
  const editableDraft =
    currentExercise &&
    currentExercise.status !== 'ready' &&
    currentExercise.status !== 'archived' &&
    remotelyEditable
      ? currentExercise
      : null;
  if (!editableDraft && validBlanks.length === 0) return null;
  if (!currentDetail.revision) throw new Error('先保存原文版本，再保存练习草稿。');

  const segmentIds = Array.from(new Set(validBlanks.map((blank) => blank.segmentId)));
  const blankInputs = exerciseBlankInputs(validBlanks, remoteExercise?.blanks);
  const nextTitle = title.trim() || currentDetail.material.title + ' · 听写';
  const remoteVersion = remoteExercise?.exerciseVersion;
  const remoteSegments = [...(remoteVersion?.segmentIds ?? [])].sort();
  const nextSegments = [...segmentIds].sort();
  const remoteBlanksByPosition = new Map(
    remoteExercise?.blanks.map((blank) => [blankPositionKey(blank), blank]) ?? [],
  );
  const blanksAreUnchanged = Boolean(
    remoteExercise &&
    blankInputs.length === remoteExercise.blanks.length &&
    blankInputs.every((blank) => {
      const prior = remoteBlanksByPosition.get(blankPositionKey(blank));
      return (
        prior &&
        prior.answer === blank.answer &&
        sameValues(prior.acceptedAnswers, blank.acceptedAnswers ?? []) &&
        prior.metadataSource === blank.metadataSource &&
        prior.targetLemma === (blank.targetLemma ?? null) &&
        prior.partOfSpeechHint === blank.partOfSpeechHint &&
        (prior.selection === undefined) === (blank.selection === undefined)
      );
    }),
  );
  if (
    remoteVersion &&
    remoteVersion.materialRevisionId === currentDetail.revision.id &&
    remoteVersion.title === nextTitle &&
    remoteVersion.mode === mode &&
    sameValues(remoteSegments, nextSegments) &&
    blanksAreUnchanged
  ) {
    setDraftExercise(remoteVersion);
    return remoteVersion;
  }

  if (editableDraft) {
    const editableRemoteVersion = remoteExercise!.exerciseVersion;
    if (
      editableRemoteVersion.version === editableDraft.version &&
      editableRemoteVersion.materialRevisionId === currentDetail.revision.id &&
      editableRemoteVersion.title === nextTitle &&
      editableRemoteVersion.mode === mode &&
      sameValues(remoteSegments, nextSegments) &&
      blanksAreUnchanged
    ) {
      setDraftExercise(editableRemoteVersion);
      return editableRemoteVersion;
    }

    const updateDraft =
      currentDetail.revision.status === 'ready' ? api.updateExercise : api.rebaseExercise;
    const updated = await updateDraft(editableDraft.id, editableDraft.version, {
      materialRevisionId: currentDetail.revision.id,
      title: nextTitle,
      mode,
      segmentIds,
      blanks: blankInputs,
      generationSettings: editableDraft.generationSettings,
      status: editableDraft.status === 'needs_review' ? 'needs_review' : 'draft',
    });
    setDraftExercise(updated.exerciseVersion);
    return updated.exerciseVersion;
  }

  if (remoteVersion?.status === 'ready' && currentDetail.revision.status !== 'ready') {
    // Fork the confirmed plan first, then carry its blanks into the transcript under repair.
    // This is preservation of an existing plan, not permission to author new clozes early.
    const forked = await api.forkExercise(remoteVersion.id);
    const updated = await api.rebaseExercise(
      forked.exerciseVersion.id,
      forked.exerciseVersion.version,
      {
        materialRevisionId: currentDetail.revision.id,
        title: nextTitle,
        mode,
        segmentIds,
        blanks: blankInputs,
        generationSettings: remoteVersion.generationSettings,
        status: 'draft',
      },
    );
    setDraftExercise(updated.exerciseVersion);
    return updated.exerciseVersion;
  }

  const created = await api.createExercise({
    materialId: currentDetail.material.id,
    materialRevisionId: currentDetail.revision.id,
    title: nextTitle,
    mode,
    segmentIds,
    blanks: blankInputs,
    generationSettings: currentExercise?.generationSettings ?? { source: 'manual_selection' },
    status: 'draft',
  });
  setDraftExercise(created.exerciseVersion);
  return created.exerciseVersion;
}

/**
 * The request blanks for saving an exercise. A blank still at the same place keeps the metadata the
 * server already holds for it (source, lemma, part of speech, selection evidence); a new or moved
 * blank is the author's own.
 */
export function exerciseBlankInputs(
  blanks: readonly LocalBlank[],
  remoteBlanks: ExerciseDetailView['blanks'] | undefined,
  /** Maps a segment id back to the id the remote blanks use, when segments were renumbered. */
  priorSegmentOf: (segmentId: string) => string = (segmentId) => segmentId,
) {
  const priorByPosition = new Map(remoteBlanks?.map((blank) => [blankPositionKey(blank), blank]));
  return blanks.map(({ segmentId, startOffset, endOffset, answer, acceptedAnswers }) => {
    const prior = priorByPosition.get(
      blankPositionKey({ segmentId: priorSegmentOf(segmentId), startOffset, endOffset }),
    );
    return {
      segmentId,
      startOffset,
      endOffset,
      answer,
      acceptedAnswers,
      metadataSource: prior ? prior.metadataSource : ('user' as const),
      targetLemma: prior?.targetLemma ?? null,
      partOfSpeechHint: prior?.partOfSpeechHint ?? ('unknown' as const),
      ...carriedSelection(prior, answer),
    };
  });
}

/**
 * Evidence explains why a blank was picked at this exact word. Keep it only while the blank still
 * sits at the same position with the same answer; a moved or rewritten blank must not reuse it.
 */
export function carriedSelection(
  prior: { answer: string; selection?: ClozeSelection } | undefined,
  answer: string,
): { selection?: ClozeSelection } {
  return prior?.selection && prior.answer === answer ? { selection: prior.selection } : {};
}

export function blankPositionKey(blank: {
  segmentId: string;
  startOffset: number;
  endOffset: number;
}) {
  return JSON.stringify([blank.segmentId, blank.startOffset, blank.endOffset]);
}

function sameValues<T>(left: readonly T[], right: readonly T[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
