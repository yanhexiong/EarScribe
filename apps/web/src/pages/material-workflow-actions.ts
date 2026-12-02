import type { ClozeReadinessIssue, ExerciseVersion, MaterialDetail } from '@listening/contracts';
import { clozeStageIssues } from '@listening/contracts';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { NavigateFunction, SetURLSearchParams } from 'react-router-dom';
import type { ListeningApi } from '../api/http-api';
import { type MaterialWorkflowStage } from '../components/material-workflow-navigation';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import type { RevisionSaver } from './material-revision-persistence';
interface ActionContext {
  detail: MaterialDetail | null;
  recognitionBusy: boolean;
  stageChangeBusy: boolean;
  stage: MaterialWorkflowStage;
  transcriptConfirmed: boolean;
  setError: Dispatch<SetStateAction<string>>;
  draftExercise: ExerciseVersion | null;
  blanks: LocalBlank[];
  setStageChangeBusy: Dispatch<SetStateAction<boolean>>;
  setNotice: Dispatch<SetStateAction<string>>;
  segments: EditableSegment[];
  activeSegmentId: string;
  segmentsHaveUnsavedChanges: () => boolean;
  saveRevision: RevisionSaver;
  setActiveSegmentId: Dispatch<SetStateAction<string>>;
  searchParams: URLSearchParams;
  skipLoadKeyRef: RefObject<string | null>;
  materialId: string;
  setSearchParams: SetURLSearchParams;
  persistDraftBlanks: (
    currentDetail: MaterialDetail,
    currentBlanks: LocalBlank[],
    currentExercise: ExerciseVersion | null,
  ) => Promise<ExerciseVersion | null>;
  api: ListeningApi;
  setDetail: Dispatch<SetStateAction<MaterialDetail | null>>;
  setDraftExercise: Dispatch<SetStateAction<ExerciseVersion | null>>;
  navigate: NavigateFunction;
  revisionId: string | null;
  editingExerciseId: string | null;
  busy: boolean;
  completionIssues: ClozeReadinessIssue[];
  syncSavedRevisionLocation: (
    savedRevisionId: string,
    segmentId?: string,
    exerciseId?: string,
    preview?: boolean,
  ) => void;
}
export function createMaterialWorkflowActions(context: ActionContext) {
  const {
    detail,
    recognitionBusy,
    stageChangeBusy,
    stage,
    transcriptConfirmed,
    setError,
    draftExercise,
    blanks,
    setStageChangeBusy,
    setNotice,
    segments,
    activeSegmentId,
    segmentsHaveUnsavedChanges,
    saveRevision,
    setActiveSegmentId,
    searchParams,
    skipLoadKeyRef,
    materialId,
    setSearchParams,
    persistDraftBlanks,
    api,
    setDetail,
    setDraftExercise,
    navigate,
    revisionId,
    editingExerciseId,
    busy,
    completionIssues,
    syncSavedRevisionLocation,
  } = context;
  async function changeWorkflowStage(nextStage: MaterialWorkflowStage) {
    if (!detail || recognitionBusy || stageChangeBusy || nextStage === stage) return;
    if (nextStage !== 'transcript' && !transcriptConfirmed) {
      setError('请先在第一阶段完成文稿与音频校对。');
      return;
    }
    if (nextStage === 'overview' && !draftExercise && !blanks.length) {
      setError('请先制作并保存挖空方案，再进入总览。');
      return;
    }
    setStageChangeBusy(true);
    setError('');
    setNotice('');
    try {
      const activeSegmentIndex = segments.findIndex((segment) => segment.id === activeSegmentId);
      let currentSegmentId = activeSegmentId;
      let currentDetail = detail;
      let currentBlanks = blanks;
      let currentExercise = draftExercise;
      if (!currentDetail.revision || segmentsHaveUnsavedChanges()) {
        if (!segments.length) {
          if (nextStage === 'overview') {
            setError('先导入或生成一份原文草稿，再进入总览。');
            return;
          }
        } else {
          const saved = await saveRevision(false, false);
          if (!saved) return;
          currentDetail = saved.detail;
          currentBlanks = saved.blanks;
          currentExercise = saved.blanks.length ? (saved.exerciseVersion ?? currentExercise) : null;
          const rebasedSegment = saved.segments[activeSegmentIndex];
          currentSegmentId =
            rebasedSegment && !rebasedSegment.metadata
              ? rebasedSegment.id
              : saved.segments.find((segment) => !segment.metadata)?.id || '';
          setActiveSegmentId(currentSegmentId);
        }
      }
      if (nextStage === 'overview' && !currentDetail.revision) {
        setError('先保存一份原文草稿，再进入总览。');
        return;
      }
      if (nextStage === 'cloze') {
        const issues = clozeStageIssues(
          currentDetail.material,
          currentDetail.revision,
          currentDetail.segments,
        );
        if (issues.length) {
          const firstIssue = issues.find((issue) => issue.segmentId);
          const params = new URLSearchParams(searchParams);
          params.set('step', 'transcript');
          params.delete('review');
          if (currentDetail.revision) params.set('revision', currentDetail.revision.id);
          if (currentExercise) params.set('exercise', currentExercise.id);
          else params.delete('exercise');
          if (firstIssue?.segmentId) {
            params.set('segment', firstIssue.segmentId);
            setActiveSegmentId(firstIssue.segmentId);
          }
          skipLoadKeyRef.current = [
            materialId,
            params.get('revision') ?? '',
            params.get('exercise') ?? '',
          ].join('|');
          setSearchParams(params, { replace: true });
          setError('挖空前请先完成文稿与音频校对：' + issues[0]!.message);
          return;
        }
      }
      if ((currentExercise || currentBlanks.length) && currentDetail.revision) {
        currentExercise = await persistDraftBlanks(currentDetail, currentBlanks, currentExercise);
        const refreshed = await api.getMaterial(materialId, currentDetail.revision.id);
        currentDetail = refreshed;
        setDetail(refreshed);
        setDraftExercise(currentExercise);
      }

      if (nextStage === 'overview') {
        navigate(
          '/materials/' +
            materialId +
            '?step=overview' +
            (currentExercise ? '&exercise=' + encodeURIComponent(currentExercise.id) : ''),
        );
        return;
      }
      const params = new URLSearchParams(searchParams);
      params.set('step', nextStage);
      if (currentDetail.revision?.id) params.set('revision', currentDetail.revision.id);
      if (currentExercise?.id) params.set('exercise', currentExercise.id);
      if (currentSegmentId) params.set('segment', currentSegmentId);
      const nextKey = [materialId, params.get('revision') ?? '', params.get('exercise') ?? ''].join(
        '|',
      );
      const currentKey = [materialId, revisionId ?? '', editingExerciseId ?? ''].join('|');
      if (nextKey !== currentKey) skipLoadKeyRef.current = nextKey;
      setSearchParams(params);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存阶段草稿失败，请重试。');
    } finally {
      setStageChangeBusy(false);
    }
  }

  async function completeTranscript() {
    if (!detail || busy || recognitionBusy || completionIssues.length) return;
    const activeIndex = segments.findIndex((segment) => segment.id === activeSegmentId);
    const saved = await saveRevision(true, false);
    if (!saved) return;
    const issues = clozeStageIssues(saved.detail.material, saved.detail.revision, saved.segments);
    if (issues.length) {
      setError(issues[0]!.message);
      return;
    }
    const params = new URLSearchParams(searchParams);
    params.set('step', 'cloze');
    params.delete('review');
    params.set('revision', saved.revisionId);
    if (saved.exerciseVersion) params.set('exercise', saved.exerciseVersion.id);
    else params.delete('exercise');
    const previousSelection = saved.segments[activeIndex];
    const target =
      previousSelection && !previousSelection.metadata && !previousSelection.excludedFromExercises
        ? previousSelection
        : saved.segments.find((segment) => !segment.metadata && !segment.excludedFromExercises);
    if (target) {
      params.set('segment', target.id);
      setActiveSegmentId(target.id);
    }
    skipLoadKeyRef.current = [materialId, saved.revisionId, params.get('exercise') ?? ''].join('|');
    setSearchParams(params);
    setNotice('第一阶段已完成。现在可以选择手动或自动 / AI 挖空。');
  }

  async function confirmReviewSentence() {
    const active = segments.find((segment) => segment.id === activeSegmentId);
    if (!active || busy || recognitionBusy) return;
    const activeIndex = segments.findIndex((segment) => segment.id === active.id);
    const saved = await saveRevision(false, false, [active.id]);
    if (!saved) return;
    const next = saved.segments
      .slice(activeIndex + 1)
      .find((segment) => !segment.metadata && !segment.excludedFromExercises);
    const target = next ?? saved.segments[activeIndex];
    if (target) setActiveSegmentId(target.id);
    syncSavedRevisionLocation(
      saved.revisionId,
      target?.id,
      saved.blanks.length ? (saved.exerciseVersion?.id ?? draftExercise?.id) : undefined,
    );
    setNotice(next ? '本句已确认并保存，继续处理下一句。' : '当前文稿的待确认句子已处理完毕。');
  }
  /** Confirms several sentences in one save and keeps the current sentence. */
  async function confirmReviewSentences(ids: readonly string[]) {
    if (!ids.length || busy || recognitionBusy) return;
    const saved = await saveRevision(false, false, ids);
    if (!saved) return;
    const activeIndex = segments.findIndex((segment) => segment.id === activeSegmentId);
    const target = saved.segments[activeIndex] ?? saved.segments[0];
    if (target) setActiveSegmentId(target.id);
    syncSavedRevisionLocation(
      saved.revisionId,
      target?.id,
      saved.blanks.length ? (saved.exerciseVersion?.id ?? draftExercise?.id) : undefined,
    );
    setNotice(`已确认 ${ids.length} 句并保存。`);
  }
  return { changeWorkflowStage, completeTranscript, confirmReviewSentence, confirmReviewSentences };
}
