import type {
  CreateExerciseInput,
  ExerciseMode,
  ExerciseVersion,
  MaterialDetail,
  TaskSummary,
  UpdateExerciseInput,
} from '@listening/contracts';
import type {
  ClozeGenerationChoice,
  ClozeGenerationMethod,
} from '../features/transcript-workspace/generation-options';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import type { ListeningApi } from '../api/http-api';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import type { ProviderStatus } from '../lib/provider-status';
import type { RevisionSaver } from './material-revision-persistence';
import { exerciseBlankInputs } from './material-exercise-persistence';
interface ActionContext {
  detail: MaterialDetail | null;
  segments: EditableSegment[];
  transcriptConfirmed: boolean;
  setError: Dispatch<SetStateAction<string>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setNotice: Dispatch<SetStateAction<string>>;
  blanks: LocalBlank[];
  draftExercise: ExerciseVersion | null;
  segmentsHaveUnsavedChanges: () => boolean;
  saveRevision: RevisionSaver;
  title: string;
  mode: ExerciseMode;
  api: ListeningApi;
  setDraftExercise: Dispatch<SetStateAction<ExerciseVersion | null>>;
  syncSavedRevisionLocation: (
    savedRevisionId: string,
    segmentId?: string,
    exerciseId?: string,
    preview?: boolean,
  ) => void;
  activeSegmentId: string;
  setDetail: Dispatch<SetStateAction<MaterialDetail | null>>;
  materialId: string;
  activeGenerationJob: TaskSummary | null;
  generationPending: boolean;
  generationResultLoading: boolean;
  generationTaskLoading: boolean;
  generationDetailLoading: boolean;
  generationTaskError: string;
  generationDetailError: string;
  generation: ClozeGenerationChoice;
  textProviderStatus: ProviderStatus;
  persistDraftBlanks: (
    currentDetail: MaterialDetail,
    currentBlanks: LocalBlank[],
    currentExercise: ExerciseVersion | null,
  ) => Promise<ExerciseVersion | null>;
  ratio: number;
  setSearchParams: SetURLSearchParams;
  revisionId: string | null;
  editingExerciseId: string | null;
  skipLoadKeyRef: RefObject<string | null>;
  busy: boolean;
  setBlanks: Dispatch<SetStateAction<LocalBlank[]>>;
  setVariantDraft: Dispatch<SetStateAction<string>>;
  searchParams: URLSearchParams;
  setFocusClozeEditor: Dispatch<SetStateAction<boolean>>;
  setGeneration: Dispatch<SetStateAction<ClozeGenerationChoice>>;
  setActiveSegmentId: Dispatch<SetStateAction<string>>;
}
export function createMaterialClozeActions(context: ActionContext) {
  const {
    detail,
    segments,
    transcriptConfirmed,
    setError,
    setBusy,
    setNotice,
    blanks,
    draftExercise,
    segmentsHaveUnsavedChanges,
    saveRevision,
    title,
    mode,
    api,
    setDraftExercise,
    syncSavedRevisionLocation,
    activeSegmentId,
    setDetail,
    materialId,
    activeGenerationJob,
    generationPending,
    generationResultLoading,
    generationTaskLoading,
    generationDetailLoading,
    generationTaskError,
    generationDetailError,
    generation,
    textProviderStatus,
    persistDraftBlanks,
    ratio,
    setSearchParams,
    revisionId,
    editingExerciseId,
    skipLoadKeyRef,
    busy,
    setBlanks,
    setVariantDraft,
    searchParams,
    setFocusClozeEditor,
    setGeneration,
    setActiveSegmentId,
  } = context;
  async function createManualExercise() {
    if (!detail || !segments.length) return;
    if (!transcriptConfirmed) {
      setError('请先完成文稿与音频校对，再保存挖空方案。');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      let currentDetail = detail;
      let currentBlanks = blanks;
      let currentDraftExercise = draftExercise;
      const changed = segmentsHaveUnsavedChanges();
      if (!detail.revision || detail.revision.status !== 'ready' || changed) {
        const saved = await saveRevision(false);
        if (!saved) return;
        currentDetail = saved.detail;
        currentBlanks = saved.blanks;
        currentDraftExercise = saved.exerciseVersion || currentDraftExercise;
      }
      const activeSegs = currentDetail.segments.filter((segment) =>
        currentBlanks.some((blank) => blank.segmentId === segment.id),
      );
      if (!activeSegs.length) {
        setError('至少为一个片段选中词或短语并添加空格。');
        return;
      }
      const editableDraft =
        currentDraftExercise &&
        currentDraftExercise.status !== 'ready' &&
        currentDraftExercise.status !== 'archived'
          ? currentDraftExercise
          : null;
      const input: CreateExerciseInput = {
        materialId: currentDetail.material.id,
        materialRevisionId: currentDetail.revision!.id,
        title: title.trim() || currentDetail.material.title + ' · 听写',
        mode,
        segmentIds: activeSegs.map((segment) => segment.id),
        // Blanks the server already has keep their source, lemma and selection evidence.
        blanks: exerciseBlankInputs(
          currentBlanks.filter((blank) =>
            activeSegs.some((segment) => segment.id === blank.segmentId),
          ),
          editableDraft ? (await api.getExercise(editableDraft.id)).blanks : undefined,
        ),
        generationSettings: { source: 'manual_selection' },
        status: 'draft',
      };
      if (editableDraft) {
        const update: UpdateExerciseInput = {
          materialRevisionId: currentDetail.revision!.id,
          title: title.trim() || currentDetail.material.title + ' · 听写',
          mode,
          segmentIds: input.segmentIds,
          blanks: input.blanks,
          generationSettings: editableDraft.generationSettings,
          status: 'draft',
        };
        const updated = await api.updateExercise(editableDraft.id, editableDraft.version, update);
        setDraftExercise(updated.exerciseVersion);
        syncSavedRevisionLocation(
          currentDetail.revision!.id,
          activeSegmentId,
          updated.exerciseVersion.id,
          true,
        );
      } else {
        const created = await api.createExercise(input);
        setDraftExercise(created.exerciseVersion);
        syncSavedRevisionLocation(
          currentDetail.revision!.id,
          activeSegmentId,
          created.exerciseVersion.id,
          true,
        );
      }
      setDetail(await api.getMaterial(materialId, currentDetail.revision?.id || undefined));
      setNotice('挖空方案已保存。预览确认后，前往第三阶段生成学习材料。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建练习失败');
    } finally {
      setBusy(false);
    }
  }

  async function generateExercise() {
    if (!transcriptConfirmed) {
      setError('请先完成文稿与音频校对，再生成挖空预览。');
      return;
    }
    if (activeGenerationJob || generationPending || generationResultLoading) {
      setError('挖空任务正在处理，请等待当前页显示生成结果。');
      return;
    }
    if (
      generationTaskLoading ||
      generationDetailLoading ||
      generationTaskError ||
      generationDetailError
    ) {
      setError(generationTaskError || generationDetailError || '正在读取挖空任务，请稍后重试。');
      return;
    }
    if (!detail?.revision?.correctedText.trim() || !segments.length) {
      setError('先保存原文和片段，再生成挖空预览。');
      return;
    }
    if (generation.method === 'ai' && textProviderStatus !== 'ready') {
      setError('文字模型尚未配置，当前不可使用 AI 生成。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let currentDetail = detail;
      let currentBlanks = blanks;
      let currentExercise = draftExercise;
      if (segmentsHaveUnsavedChanges()) {
        const saved = await saveRevision(false);
        if (!saved) return;
        currentDetail = saved.detail;
        currentBlanks = saved.blanks;
        currentExercise = saved.exerciseVersion ?? currentExercise;
      }
      // Keep prior manual work as its own draft before loading generated results.
      if (currentExercise || currentBlanks.length)
        currentExercise = await persistDraftBlanks(currentDetail, currentBlanks, currentExercise);
      const job = await api.generateExercise(detail.material.id, {
        materialRevisionId: currentDetail.revision!.id,
        mode: mode === 'manual' ? 'comprehensive' : mode,
        ratio: ratio / 100,
        useAI: generation.method === 'ai',
        ...(generation.method === 'evidence'
          ? { selector: 'evidence' as const, difficulty: 'auto' as const }
          : {}),
        transcribe: false,
      });
      if (!job.jobId) throw new Error('生成任务没有返回任务编号，请重试。');
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          params.set('step', 'cloze');
          params.set('clozeTab', 'automatic');
          params.set('generationTask', job.jobId!);
          params.set('clozeView', 'edit');
          params.set('revision', currentDetail.revision!.id);
          if (currentExercise) params.set('exercise', currentExercise.id);
          const key = [materialId, params.get('revision') ?? '', params.get('exercise') ?? ''].join(
            '|',
          );
          if (key !== [materialId, revisionId ?? '', editingExerciseId ?? ''].join('|'))
            skipLoadKeyRef.current = key;
          return params;
        },
        { replace: true },
      );
      setNotice('正在生成挖空预览，完成后将在本页显示。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生成挖空预览失败');
    } finally {
      setBusy(false);
    }
  }

  async function discardClozeDraft() {
    if (!draftExercise || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.discardExercise(draftExercise.id, draftExercise.version);
      setDraftExercise(null);
      setBlanks([]);
      setVariantDraft('');
      setNotice('已放弃此挖空方案，可重新选择挖空方式。原文和音频已保留。');
      const params = new URLSearchParams(searchParams);
      params.delete('exercise');
      params.delete('generationTask');
      params.set('clozeView', 'edit');
      params.set('clozeTab', 'automatic');
      setSearchParams(params, { replace: true });
      setFocusClozeEditor(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '放弃方案失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  function configureNewCloze(method: ClozeGenerationMethod = generation.method) {
    setGeneration((current) => ({ ...current, method }));
    setNotice('');
    setFocusClozeEditor(true);
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('clozeView', 'edit');
        params.set('clozeTab', 'automatic');
        params.delete('generationTask');
        return params;
      },
      { replace: true },
    );
  }

  function editGeneratedPreview(segmentId = activeSegmentId) {
    setNotice('');
    setFocusClozeEditor(true);
    setActiveSegmentId(segmentId);
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('clozeTab', 'manual');
        params.set('clozeView', 'edit');
        if (segmentId) params.set('segment', segmentId);
        return params;
      },
      { replace: true },
    );
  }
  return {
    createManualExercise,
    generateExercise,
    discardClozeDraft,
    configureNewCloze,
    editGeneratedPreview,
  };
}
