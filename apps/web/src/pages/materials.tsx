import { useCopy } from '../i18n/context';
import type {
  ExerciseMode,
  ExerciseVersion,
  MaterialDetail,
  TaskSummary,
} from '@listening/contracts';
import { loadModelReadiness, modelReadiness } from '../lib/model-readiness';
import { MaterialAudioActions } from '../components/tts-actions';
import {
  DEFAULT_CLOZE_GENERATION,
  generationChoiceFrom,
  type ClozeGenerationChoice,
} from '../features/transcript-workspace/generation-options';
import { ArrowLeft, Check } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/context';
import { type ClozeMethod } from '../components/cloze-method-workspace';
import { ErrorState, LoadingState } from '../components/feedback';
import {
  processingOptionsError,
  useMaterialProcessingOptions,
} from '../components/material-processing-options';
import {
  MaterialWorkflowNavigation,
  type MaterialWorkflowStage,
} from '../components/material-workflow-navigation';
import { PageHeading } from '../components/page-heading';
import { usePageCrumb } from '../components/shell-outlet';
import { type SelectedWordRange } from '../components/word-cloze-picker';
import {
  LazyReviewProcessingDrawer,
  LazyTranscriptAcquisition,
  LazyTranscriptImportDialog,
  LazyTranscriptReviewWorkspace,
} from '../features/transcript-workspace/lazy-transcript-panels';
import { reconcileTranscriptBlanks } from '../features/transcript-workspace/review-logic';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import { useMaterialTasks, useTask } from '../features/transcript-workspace/use-task';
import type { SpeechInput } from '../features/transcript-workspace/speech-input';
import type { ProviderStatus } from '../lib/provider-status';

import { transcriptReviewSummary } from '../lib/transcript-review';
import { useSentenceShortcuts } from '../lib/use-sentence-shortcuts';
import { useTaskDetail } from '../lib/use-task-detail';
import { createMaterialClozeActions } from './material-cloze-actions';
import { MaterialClozeEditor } from './material-cloze-editor';
import { MaterialClozePreview } from './material-cloze-preview';
import { persistMaterialExercise } from './material-exercise-persistence';
import { clozeRatioPercent, loadDefaultClozeRatio } from './material-generation-defaults';
import { createMaterialProcessingActions } from './material-processing-actions';
import { MaterialProcessingPanel } from './material-processing-panel';
import { saveMaterialRevision, type RevisionSaveResult } from './material-revision-persistence';
import {
  editableFromSegment,
  resolveEditorSegments,
  segmentsDifferFromSaved,
} from './revision-segment-inputs';
import { mergeAutosavedSegments } from './transcript-autosave';
import { useTranscriptAutosave, type AutosaveSaved } from './use-transcript-autosave';
import { LocalDraftRecoveryBar } from '../features/transcript-workspace/local-draft-recovery';
import { createMaterialWorkflowActions } from './material-workflow-actions';
import './materials-processing.css';

function generatedExerciseOutput(
  output: unknown,
): { exerciseVersionId?: string; revisionId?: string } | undefined {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return undefined;
  const exerciseVersionId = Reflect.get(output, 'exerciseVersionId');
  const revisionId = Reflect.get(output, 'revisionId');
  return {
    ...(typeof exerciseVersionId === 'string' ? { exerciseVersionId } : {}),
    ...(typeof revisionId === 'string' ? { revisionId } : {}),
  };
}

export function MaterialEditorPage() {
  const t = useCopy();
  const api = useApi();
  const navigate = useNavigate();
  const { materialId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const editingExerciseId = searchParams.get('exercise');
  const revisionId = searchParams.get('revision');
  const requestedSegmentRef = useRef(searchParams.get('segment'));
  const skipLoadKeyRef = useRef<string | null>(null);
  const pendingRevisionWriteRef = useRef<{ inputKey: string; revisionId: string } | null>(null);
  requestedSegmentRef.current = searchParams.get('segment');
  const requestedStage = searchParams.get('step');
  const focusReviewQueue =
    requestedStage === 'transcript' && searchParams.get('review') === 'alignment';
  const clozeMethod: ClozeMethod =
    searchParams.get('clozeTab') === 'automatic' ? 'automatic' : 'manual';
  const clozeView = searchParams.get('clozeView');
  const clozePreviewRef = useRef<HTMLElement>(null);
  const clozeEditorRef = useRef<HTMLElement>(null);
  const [focusClozeEditor, setFocusClozeEditor] = useState(false);
  function changeClozeMethod(method: ClozeMethod) {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('clozeTab', method);
        params.set('clozeView', 'edit');
        return params;
      },
      { replace: true },
    );
  }

  const [detail, setDetail] = useState<MaterialDetail | null>(null);
  usePageCrumb(detail?.material.id === materialId ? detail.material.title : undefined);
  const [segments, setSegments] = useState<EditableSegment[]>([]);
  const [transcriptBannerTarget, setTranscriptBannerTarget] = useState<HTMLDivElement | null>(null);
  const [activeSegmentId, setActiveSegmentId] = useState('');
  const [blanks, setBlanks] = useState<LocalBlank[]>([]);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<ExerciseMode>('comprehensive');
  const [ratio, setRatio] = useState(20);
  const [generation, setGeneration] = useState<ClozeGenerationChoice>(DEFAULT_CLOZE_GENERATION);
  const [textProviderStatus, setTextProviderStatus] = useState<ProviderStatus>('loading');
  const [clozeModel, setClozeModel] = useState('');
  const [speechProviderStatus, setSpeechProviderStatus] = useState<ProviderStatus>('loading');
  const [speechModel, setSpeechModel] = useState('');
  const [recognitionBusy, setRecognitionBusy] = useState(false);
  const [transcriptionSubmission, setTranscriptionSubmission] = useState('');
  const [variantDraft, setVariantDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [stageChangeBusy, setStageChangeBusy] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const audioInput = useRef<HTMLInputElement>(null);
  const [processingSettingsOpen, setProcessingSettingsOpen] = useState(false);
  const [transcriptImportOpen, setTranscriptImportOpen] = useState(false);
  const translationAwaitRef = useRef<() => Promise<boolean>>(async () => true);
  const translationCommitRef = useRef<() => void>(() => {});
  const translationDraftsRef = useRef<Record<string, string>>({});
  const registerTranslationAwait = useCallback((awaitInFlight: () => Promise<boolean>) => {
    translationAwaitRef.current = awaitInFlight;
  }, []);
  const registerTranslationCommit = useCallback((commit: () => void) => {
    translationCommitRef.current = commit;
  }, []);
  const registerTranslationDrafts = useCallback((drafts: Record<string, string>) => {
    translationDraftsRef.current = drafts;
  }, []);
  const [processingBusy, setProcessingBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savedVersion, setSavedVersion] = useState<string | null>(null);
  const [draftExercise, setDraftExercise] = useState<ExerciseVersion | null>(null);
  const [processingRevision, setProcessingRevision] = useState<string | null | undefined>(
    undefined,
  );
  const processing = useMaterialProcessingOptions(
    materialId,
    processingRevision,
    processingRevision !== undefined,
  );
  const [processingPreview, setProcessingPreview] = useState<Array<{
    text: string;
    metadata?: unknown;
  }> | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const generationTaskId = searchParams.get('generationTask');
  const materialTaskList = useMaterialTasks(materialId);
  const generationTaskState = useTask(generationTaskId);
  const generationTaskSummary = generationTaskId
    ? ((generationTaskState.task?.id === generationTaskId ? generationTaskState.task : null) ??
      materialTaskList.tasks.find((task) => task.id === generationTaskId) ??
      null)
    : null;
  const activeGenerationJob =
    materialTaskList.tasks.find(
      (task) => task.type === 'generate' && ['queued', 'running'].includes(task.status),
    ) ?? null;
  const generationTaskError = generationTaskState.error || materialTaskList.error;
  const generationTaskLoading =
    materialTaskList.loading || Boolean(generationTaskId && generationTaskState.loading);
  const generationDetailResource = useTaskDetail(generationTaskSummary, {
    enabled: Boolean(
      generationTaskId &&
      generationTaskSummary?.id === generationTaskId &&
      !['queued', 'running'].includes(generationTaskSummary.status),
    ),
  });
  const generationTask =
    generationDetailResource.state.status === 'loaded'
      ? generationDetailResource.state.detail
      : null;
  const generationDetailError =
    generationDetailResource.state.status === 'error' ? generationDetailResource.state.message : '';
  const generationDetailLoading = generationDetailResource.state.status === 'loading';
  const generatedOutput = generatedExerciseOutput(generationTask?.output);
  const generatedVersionId =
    typeof generatedOutput?.exerciseVersionId === 'string'
      ? generatedOutput.exerciseVersionId
      : null;
  const generationPending = Boolean(
    generationTaskId &&
    (!generationTaskSummary || ['queued', 'running'].includes(generationTaskSummary.status)),
  );
  const generationResultLoading = Boolean(
    generationTaskId &&
    generationTaskSummary &&
    ['needs_review', 'succeeded'].includes(generationTaskSummary.status) &&
    !generationDetailError &&
    (!generationTask || (generatedVersionId && draftExercise?.id !== generatedVersionId)),
  );

  useEffect(() => {
    let mounted = true;
    let refreshing = false;
    async function refreshProviderStatus() {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      try {
        const readiness = modelReadiness(await api.getModelSettings());
        if (mounted) {
          setTextProviderStatus(readiness.aiCloze);
          setClozeModel(readiness.clozeModel);
          setSpeechProviderStatus(readiness.speech);
          setSpeechModel(readiness.speechModel);
        }
      } catch {
        if (mounted) {
          setTextProviderStatus('unavailable');
          setClozeModel('');
          setSpeechProviderStatus('unavailable');
        }
      } finally {
        refreshing = false;
      }
    }
    window.addEventListener('focus', refreshProviderStatus);
    document.addEventListener('visibilitychange', refreshProviderStatus);
    return () => {
      mounted = false;
      window.removeEventListener('focus', refreshProviderStatus);
      document.removeEventListener('visibilitychange', refreshProviderStatus);
    };
  }, [api]);

  const desiredStage: MaterialWorkflowStage =
    requestedStage === 'overview' || requestedStage === 'transcript' || requestedStage === 'cloze'
      ? requestedStage
      : editingExerciseId || detail?.revision?.status === 'ready'
        ? 'cloze'
        : 'transcript';

  const reviewSummary = transcriptReviewSummary(
    detail?.material ?? { mediaId: null, durationMs: null },
    segments.map((segment) => ({
      ...segment.source,
      text: segment.text,
      timeStartMs: segment.startMs,
      timeEndMs: segment.endMs,
      excludedFromExercises: segment.excluded,
      alignmentStatus:
        segment.text !== segment.source.text ||
        segment.startMs !== segment.source.timeStartMs ||
        segment.endMs !== segment.source.timeEndMs
          ? 'needs_review'
          : segment.source.alignmentStatus,
    })),
  );
  const completionIssues = reviewSummary.blockingIssues;
  const transcriptConfirmed = Boolean(
    detail?.revision?.status === 'ready' &&
    !completionIssues.length &&
    !reviewSummary.pending.length &&
    segments.length === detail.segments.length &&
    segments.every(
      (segment) =>
        segment.excluded ===
        (segment.source.excludedFromExercises || Boolean(segment.source.metadata)),
    ),
  );
  const stage: MaterialWorkflowStage =
    desiredStage !== 'transcript' && !transcriptConfirmed ? 'transcript' : desiredStage;

  const showingClozePreview =
    stage === 'cloze' &&
    blanks.length > 0 &&
    !generationPending &&
    !generationResultLoading &&
    (clozeView === 'preview' ||
      (!clozeView &&
        Boolean(editingExerciseId) &&
        (clozeMethod === 'automatic' ||
          (!searchParams.has('clozeTab') && !searchParams.has('segment')))));

  useEffect(() => {
    if (!showingClozePreview && !focusClozeEditor) return;
    const frame = requestAnimationFrame(() => {
      const target = showingClozePreview ? clozePreviewRef.current : clozeEditorRef.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'start' });
      setFocusClozeEditor(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [showingClozePreview, focusClozeEditor]);

  function syncSavedRevisionLocation(
    savedRevisionId: string,
    segmentId?: string,
    exerciseId?: string,
    preview = false,
  ) {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('revision', savedRevisionId);
        if (segmentId) params.set('segment', segmentId);
        if (exerciseId) params.set('exercise', exerciseId);
        if (preview) params.set('clozeView', 'preview');
        if (
          current.get('revision') !== params.get('revision') ||
          current.get('exercise') !== params.get('exercise')
        ) {
          skipLoadKeyRef.current = [
            materialId,
            params.get('revision') ?? '',
            params.get('exercise') ?? '',
          ].join('|');
        }
        return params;
      },
      { replace: true },
    );
  }

  async function load() {
    try {
      const [latest, existingExercise, defaultRatio, models] = await Promise.all([
        api.getMaterial(materialId),
        editingExerciseId ? api.getExercise(editingExerciseId) : Promise.resolve(null),
        loadDefaultClozeRatio(() => api.getSettings()),
        loadModelReadiness(() => api.getModelSettings()),
      ]);
      const next =
        existingExercise &&
        latest.revision?.id !== existingExercise.exerciseVersion.materialRevisionId
          ? await api.getMaterial(materialId, existingExercise.exerciseVersion.materialRevisionId)
          : !existingExercise && revisionId && revisionId !== latest.revision?.id
            ? await api.getMaterial(materialId, revisionId)
            : latest;
      setDetail(next);
      setProcessingRevision(next.revision?.id ?? null);
      setRatio(
        typeof existingExercise?.exerciseVersion.generationSettings.ratio === 'number'
          ? clozeRatioPercent(existingExercise.exerciseVersion.generationSettings.ratio)
          : defaultRatio,
      );
      if (typeof existingExercise?.exerciseVersion.generationSettings.useAI === 'boolean')
        setGeneration(generationChoiceFrom(existingExercise.exerciseVersion.generationSettings));
      setTextProviderStatus(models.aiCloze);
      setClozeModel(models.clozeModel);
      setSpeechProviderStatus(models.speech);
      setSpeechModel(models.speechModel);
      setTitle(existingExercise?.exerciseVersion.title || next.material.title + t(' · 听写'));
      setSegments(next.segments.map(editableFromSegment));
      const requestedSegment = requestedSegmentRef.current;
      const requestedSegmentExists = next.segments.some(
        (segment) => segment.id === requestedSegment,
      );
      const segmentsWithBlanks = new Set(
        existingExercise?.blanks
          .filter((blank) =>
            next.segments.some(
              (segment) =>
                segment.id === blank.segmentId &&
                !segment.metadata &&
                !segment.excludedFromExercises,
            ),
          )
          .map((blank) => blank.segmentId) ?? [],
      );
      const selectedSegmentId = requestedSegmentExists
        ? requestedSegment!
        : (focusReviewQueue
            ? transcriptReviewSummary(next.material, next.segments).sentences.find(
                (sentence) => sentence.messages.length,
              )?.id
            : null) ||
          next.segments.find((segment) => segmentsWithBlanks.has(segment.id))?.id ||
          next.segments.find((segment) => !segment.metadata)?.id ||
          '';
      setActiveSegmentId(selectedSegmentId);
      setDraftExercise(existingExercise?.exerciseVersion || null);
      if (existingExercise) {
        setMode(existingExercise.exerciseVersion.mode);
        setBlanks(
          existingExercise.blanks
            .map((blank) => ({
              segmentId: blank.segmentId,
              startOffset: blank.startOffset,
              endOffset: blank.endOffset,
              answer: blank.answer,
              acceptedAnswers: blank.acceptedAnswers,
              ...(blank.selection ? { selection: blank.selection } : {}),
            }))
            .filter((blank) =>
              next.segments.some(
                (segment) =>
                  segment.id === blank.segmentId &&
                  !segment.metadata &&
                  !segment.excludedFromExercises,
              ),
            ),
        );
      } else {
        setBlanks([]);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '编辑器无法加载材料');
    }
  }
  useEffect(() => {
    const key = [materialId, revisionId ?? '', editingExerciseId ?? ''].join('|');
    if (skipLoadKeyRef.current === key) {
      skipLoadKeyRef.current = null;
      return;
    }
    skipLoadKeyRef.current = null;
    pendingRevisionWriteRef.current = null;
    void load();
  }, [materialId, editingExerciseId, revisionId]);

  useEffect(() => {
    if (!detail) return;
    if (requestedStage === 'overview') {
      navigate('/materials/' + materialId + '?step=overview', { replace: true });
      return;
    }
    if (requestedStage === 'cloze' && !transcriptConfirmed) {
      const params = new URLSearchParams(searchParams);
      params.set('step', 'transcript');
      params.delete('review');
      params.delete('clozeView');
      setSearchParams(params, { replace: true });
      return;
    }
    if (requestedStage === 'transcript' || requestedStage === 'cloze') return;
    const inferredStage: MaterialWorkflowStage = transcriptConfirmed ? 'cloze' : 'transcript';
    const params = new URLSearchParams(searchParams);
    params.set('step', inferredStage);
    setSearchParams(params, { replace: true });
  }, [
    detail,
    transcriptConfirmed,
    editingExerciseId,
    materialId,
    navigate,
    requestedStage,
    searchParams,
    setSearchParams,
  ]);

  function selectActiveSegment(segmentId: string) {
    if (recognitionBusy) return;
    setActiveSegmentId(segmentId);
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('segment', segmentId);
        return params;
      },
      { replace: true },
    );
  }

  function selectSentence(direction: -1 | 1) {
    const selectable = segments.filter((segment) => !segment.excluded && !segment.source.metadata);
    const currentIndex = selectable.findIndex((segment) => segment.id === activeSegmentId);
    const next = selectable[currentIndex + direction];
    if (next) selectActiveSegment(next.id);
  }

  useSentenceShortcuts(
    stage === 'cloze' && !busy && !recognitionBusy && !showingClozePreview,
    selectSentence,
  );

  const refreshActiveGeneration = useCallback(async () => {
    await Promise.all([materialTaskList.refresh(), generationTaskState.refresh()]);
  }, [generationTaskState.refresh, materialTaskList.refresh]);

  useEffect(() => {
    if (stage !== 'cloze') return;
    void refreshActiveGeneration();
  }, [refreshActiveGeneration, stage]);

  useEffect(() => {
    if (
      stage !== 'cloze' ||
      !generationTaskId ||
      !generationTask ||
      !['needs_review', 'succeeded'].includes(generationTask.status) ||
      !generatedVersionId
    )
      return;
    if (editingExerciseId === generatedVersionId) {
      if (draftExercise?.id === generatedVersionId) {
        setNotice('挖空预览已生成，可在本页检查并调整。');
        setSearchParams(
          (current) => {
            const params = new URLSearchParams(current);
            params.delete('generationTask');
            params.set('clozeView', 'preview');
            return params;
          },
          { replace: true },
        );
      }
      return;
    }
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('step', 'cloze');
        params.set('clozeTab', 'automatic');
        params.set('exercise', generatedVersionId);
        if (typeof generatedOutput?.revisionId === 'string')
          params.set('revision', generatedOutput.revisionId);
        return params;
      },
      { replace: true },
    );
  }, [
    stage,
    generationTaskId,
    generationTask,
    generatedVersionId,
    editingExerciseId,
    draftExercise?.id,
    setSearchParams,
  ]);

  useEffect(() => {
    if (generationTaskSummary && ['failed', 'cancelled'].includes(generationTaskSummary.status))
      setNotice('');
  }, [generationTaskSummary]);

  const activeSegment = segments.find((segment) => segment.id === activeSegmentId);
  const resolvedSegments = useMemo(
    () =>
      resolveEditorSegments(segments, {
        mediaId: detail?.material.mediaId ?? null,
        durationMs: detail?.material.durationMs ?? null,
      }),
    [segments, detail?.material.mediaId, detail?.material.durationMs],
  );
  const resolvedById = useMemo(
    () => new Map(resolvedSegments.map((segment) => [segment.id, segment])),
    [resolvedSegments],
  );
  const [segmentIdRemap, setSegmentIdRemap] = useState<{
    revisionId: string;
    map: Record<string, string>;
  } | null>(null);
  const autosave = useTranscriptAutosave({
    api,
    materialId,
    detail,
    segments,
    resolvedSegments,
    enabled:
      stage === 'transcript' && !busy && !recognitionBusy && !processingBusy && !stageChangeBusy,
    // Rebasing a dictation exercise onto edited text stays an explicit decision.
    manualReason:
      draftExercise || blanks.length
        ? '这份文稿已用于听写练习，改动请点「保存原文草稿」保存'
        : null,
    hasTranslationDrafts: () => Object.keys(translationDraftsRef.current).length > 0,
    awaitTranslations: () => translationAwaitRef.current(),
    onSaved: applyAutosave,
    onRestoreLocal: (restored, changed) => {
      replaceReviewSegments(restored);
      setNotice(`已恢复上次没来得及保存的改动（${changed} 句）。`);
    },
  });
  // An explicit save waits for a running autosave, then runs on the state it produced.
  const deferredSave = useRef<{
    args: Parameters<typeof saveRevisionNow>;
    resolve: (result: RevisionSaveResult) => void;
  } | null>(null);
  const [deferredSaveTick, setDeferredSaveTick] = useState(0);
  const lastAutosaveAtRef = useRef(0);
  useEffect(() => {
    const pending = deferredSave.current;
    if (!pending) return;
    deferredSave.current = null;
    void saveRevisionNow(...pending.args).then(pending.resolve);
    // saveRevisionNow is read from the render that follows the autosave.
  }, [deferredSaveTick]);

  const selectedBlanks = useMemo(
    () =>
      blanks
        .filter((blank) => blank.segmentId === activeSegmentId)
        .sort((a, b) => a.startOffset - b.startOffset),
    [blanks, activeSegmentId],
  );

  function segmentsHaveUnsavedChanges() {
    if (!detail) return false;
    return (
      Object.keys(translationDraftsRef.current).length > 0 ||
      segmentsDifferFromSaved(resolvedSegments, detail.segments)
    );
  }

  /**
   * An import marks the sentences it filled as needing review without a revision write. Take the
   * flags from the server and leave every other editor field alone.
   */
  async function refreshTranslationFlags() {
    const revisionId = detail?.revision?.id;
    if (!revisionId) return;
    try {
      const fresh = await api.getMaterial(materialId, revisionId);
      if (fresh.revision?.id !== revisionId) return;
      const flags = new Map(
        fresh.segments.map((segment) => [segment.id, segment.translationNeedsReview]),
      );
      setDetail((current) =>
        current?.revision?.id === revisionId ? { ...current, segments: fresh.segments } : current,
      );
      setSegments((current) =>
        current.map((segment) =>
          flags.has(segment.id)
            ? {
                ...segment,
                translationNeedsReview: flags.get(segment.id) ?? false,
                source: { ...segment.source, translationNeedsReview: flags.get(segment.id) },
              }
            : segment,
        ),
      );
    } catch {
      // The translations themselves reloaded; the flags catch up on the next load.
    }
  }

  function replaceReviewSegments(next: EditableSegment[]) {
    const reconciliation = reconcileTranscriptBlanks(segments, next, blanks);
    setSegments(next);
    setBlanks(reconciliation.blanks);
    setSavedVersion(null);
    setError('');
    if (reconciliation.droppedCount)
      setNotice(
        `文稿结构调整后 ${reconciliation.droppedCount} 个与新句边界相交或无法对应的挖空已移除，请在挖空阶段重新选择。`,
      );
  }

  function addWordBlanks(ranges: SelectedWordRange[]) {
    if (!transcriptConfirmed) {
      setError('请先完成文稿与音频校对，再开始挖空。');
      return;
    }
    if (!activeSegment || activeSegment.source.metadata || activeSegment.excluded) return;
    if (
      ranges.some(
        (range) =>
          !range.answer.trim() ||
          blanks.some(
            (blank) =>
              blank.segmentId === activeSegment.id &&
              range.startOffset < blank.endOffset &&
              range.endOffset > blank.startOffset,
          ),
      )
    ) {
      setError('所选单词与已有挖空重叠，请重新选择。');
      return;
    }
    setError('');
    setBlanks((current) => [
      ...current,
      ...ranges.map((range) => ({ ...range, segmentId: activeSegment.id, acceptedAnswers: [] })),
    ]);
  }

  useEffect(() => {
    if (stage !== 'cloze') return;
    const cue = segments.find((segment) => segment.id === activeSegmentId);
    if (cue && !cue.excluded && !cue.source.metadata) return;
    const first = segments.find((segment) => !segment.excluded && !segment.source.metadata);
    if (first) selectActiveSegment(first.id);
  }, [stage, segments, activeSegmentId]);

  async function attachAudio(file?: File) {
    if (!file) return;
    setAudioBusy(true);
    setError('');
    try {
      setDetail(await api.attachMaterialAudio(materialId, file, detail?.revision?.id));
      setNotice('音频已添加。可继续校对文字和时间范围。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '添加音频失败');
    } finally {
      setAudioBusy(false);
    }
  }

  function applyAutosave({ detail: saved, sent, idMap, forked }: AutosaveSaved) {
    lastAutosaveAtRef.current = Date.now();
    setDetail(saved);
    setSegments((current) => mergeAutosavedSegments(current, sent, saved.segments, idMap));
    const savedRevisionId = saved.revision?.id;
    if (!forked || !savedRevisionId) return;
    const rename = (id: string) => idMap[id] ?? id;
    setBlanks((current) =>
      current.map((blank) => ({ ...blank, segmentId: rename(blank.segmentId) })),
    );
    setActiveSegmentId(rename);
    setSegmentIdRemap({ revisionId: savedRevisionId, map: idMap });
    setProcessingRevision(savedRevisionId);
    syncSavedRevisionLocation(savedRevisionId, rename(activeSegmentId));
  }

  async function saveRevision(
    ...args: Parameters<typeof saveRevisionNow>
  ): Promise<RevisionSaveResult> {
    if (autosave.idle()) return saveRevisionNow(...args);
    await autosave.flush();
    return new Promise((resolve) => {
      deferredSave.current = { args, resolve };
      setDeferredSaveTick((tick) => tick + 1);
    });
  }

  async function saveRevisionNow(
    publishAfterSave = false,
    syncLocation = true,
    confirmedSegmentIds?: readonly string[],
  ) {
    return saveMaterialRevision(
      {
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
      },
      publishAfterSave,
      syncLocation,
      confirmedSegmentIds,
    );
  }

  async function persistDraftBlanks(
    currentDetail: MaterialDetail,
    currentBlanks: LocalBlank[],
    currentExercise: ExerciseVersion | null,
  ): Promise<ExerciseVersion | null> {
    return persistMaterialExercise(
      { api, title, mode, setDraftExercise },
      currentDetail,
      currentBlanks,
      currentExercise,
    );
  }

  const { alignOrTranscribe, previewProcessing, processWithRules } =
    createMaterialProcessingActions({
      recognitionBusy,
      transcriptionSubmission,
      processing,
      setError,
      detail,
      segments,
      speechProviderStatus,
      setTranscriptionSubmission,
      saveRevision,
      segmentsHaveUnsavedChanges,
      savedVersion,
      draftExercise,
      setBusy,
      persistDraftBlanks,
      blanks,
      api,
      materialTaskList,
      setProcessingSettingsOpen,
      setNotice,
      setPreviewBusy,
      setProcessingPreview,
      setProcessingBusy,
      navigate,
    });

  function addAcceptedVariant(blankIndex: number) {
    const variants = variantDraft
      .split(/[\n,，]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (!variants.length) return;
    setBlanks((current) =>
      current.map((blank, index) =>
        index === blankIndex
          ? {
              ...blank,
              acceptedAnswers: Array.from(new Set([...blank.acceptedAnswers, ...variants])),
            }
          : blank,
      ),
    );
    setVariantDraft('');
  }

  const { changeWorkflowStage, completeTranscript, confirmReviewSentence, confirmReviewSentences } =
    createMaterialWorkflowActions({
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
    });
  const {
    createManualExercise,
    generateExercise,
    discardClozeDraft,
    configureNewCloze,
    editGeneratedPreview,
  } = createMaterialClozeActions({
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
  });
  if (!detail)
    return error ? (
      <ErrorState message={t(error)} onRetry={() => void load()} />
    ) : (
      <LoadingState label={t('正在准备材料编辑器')} />
    );

  const currentRevision = detail.revision;
  const hasSourceText = Boolean(currentRevision?.correctedText.trim() && segments.length);
  const completedStages: MaterialWorkflowStage[] = [
    ...(transcriptConfirmed ? (['transcript'] as const) : []),
    ...(draftExercise || blanks.length ? (['cloze'] as const) : []),
  ];
  const publishedHistory = detail.exercises
    .flatMap((entry) => entry.versions)
    .filter((version) => version.status === 'ready')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const transcriptAcquisitionProps = {
    bannerTarget: transcriptBannerTarget,
    materialId: detail.material.id,
    revisionId: detail.revision?.id ?? detail.material.currentRevisionId,
    sourceUrl: detail.material.sourceUrl,
    mediaId: detail.material.mediaId,
    durationMs: detail.material.durationMs,
    audioUrl: detail.material.mediaId ? api.getMediaUrl(detail.material.mediaId) : null,
    loadWaveform: detail.material.mediaId
      ? (signal: AbortSignal) => api.getMediaWaveform(detail.material.mediaId!, signal)
      : undefined,
    speechStatus: speechProviderStatus,
    processingOptions: processing.value ?? { splitOnCommas: true, maxSentenceWords: 25 },
    disabled:
      busy ||
      recognitionBusy ||
      processingBusy ||
      Boolean(processing.value && processingOptionsError(processing.value)),
    onImportText: () => setTranscriptImportOpen(true),
    onAttachAudio: () => audioInput.current?.click(),
    beforeStartOcr: async () => {
      const saved = await saveRevision(false);
      if (!saved) throw new Error('当前文稿修改尚未保存，请先保存草稿后再开始字幕识别。');
      return saved.revisionId;
    },
    onStartSpeech: (input: SpeechInput) => alignOrTranscribe(true, input),
    onTaskSettled: (_taskId: string, _kind: 'ocr' | 'speech', task: TaskSummary | null) => {
      if (!['succeeded', 'needs_review'].includes(task?.status ?? '')) return;
      if (segmentsHaveUnsavedChanges()) {
        setNotice(
          '识别已完成；当前改稿尚未保存，已保留编辑内容。请先保存草稿，再点击任务结果的“查看新版本”。',
        );
        return;
      }
      // Edits made while recognition ran are already saved; jumping to the result would pull
      // the learner away from them.
      if (task && lastAutosaveAtRef.current > Date.parse(task.createdAt)) {
        setNotice(
          '识别已完成；识别期间的改稿已自动保存，编辑内容保持不变。要看识别结果，请点击任务结果的“查看新版本”。',
        );
        return;
      }
      const newRevisionId = task?.outputSummary?.fields?.revisionId;
      if (typeof newRevisionId === 'string') {
        setSearchParams(
          (current) => {
            const params = new URLSearchParams(current);
            params.set('revision', newRevisionId);
            params.delete('segment');
            return params;
          },
          { replace: true },
        );
      } else void load();
    },
  };

  function switchRevision(revisionId: string) {
    skipLoadKeyRef.current = null;
    setDetail(null);
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('step', 'transcript');
        params.set('revision', revisionId);
        params.delete('exercise');
        params.delete('segment');
        params.delete('review');
        params.delete('clozeTab');
        params.delete('clozeView');
        return params;
      },
      { replace: true },
    );
  }

  async function saveAndSwitchRevision(revisionId: string) {
    const saved = await saveRevision(false, false);
    if (!saved) return false;
    switchRevision(revisionId);
    return true;
  }

  return (
    <div className="page-stack" data-material-stage={stage}>
      <button
        className="back-link material-editor-back"
        type="button"
        onClick={() =>
          transcriptConfirmed && draftExercise
            ? void changeWorkflowStage('overview')
            : navigate('/materials')
        }
        disabled={stageChangeBusy || busy || recognitionBusy || processingBusy}
      >
        <ArrowLeft size={15} />
        <span>{transcriptConfirmed && draftExercise ? t('返回总览') : t('返回材料库')}</span>
      </button>
      <PageHeading
        title={stage === 'transcript' ? t('文稿准备与校对') : t('制作挖空练习')}
        description={detail.material.title}
        actions={
          stage === 'transcript' && hasSourceText ? (
            <>
              <LazyTranscriptAcquisition {...transcriptAcquisitionProps} hasTranscript />
              {publishedHistory ? (
                <Link
                  className="button button--quiet"
                  to={`/materials/${materialId}?step=overview&exercise=${publishedHistory.id}`}
                >
                  {t('查看已发布版本')}
                </Link>
              ) : null}
            </>
          ) : undefined
        }
      />
      {stage === 'transcript' ? (
        <div ref={setTranscriptBannerTarget} className="transcript-task-slot" />
      ) : null}
      {!(stage === 'transcript' && !hasSourceText) ? (
        <MaterialWorkflowNavigation
          stage={stage === 'overview' ? 'transcript' : stage}
          locked={{
            ...(!transcriptConfirmed
              ? { cloze: '先完成文稿与音频校对', overview: '先完成文稿校对和挖空' }
              : {}),
            ...(transcriptConfirmed && !draftExercise && !blanks.length
              ? { overview: '先制作并保存挖空方案' }
              : {}),
          }}
          completed={completedStages}
          disabled={busy || recognitionBusy || processingBusy || stageChangeBusy || ttsBusy}
          onNavigate={(nextStage) => void changeWorkflowStage(nextStage)}
        />
      ) : null}
      {error && !showingClozePreview && !processingSettingsOpen ? (
        <ErrorState
          message={t(error)}
          onRetry={generationResultLoading ? () => void load() : undefined}
        />
      ) : null}
      {notice ? (
        <div className="notice notice--success notice--toast" role="status">
          <Check size={16} />
          {t(notice)}
        </div>
      ) : null}
      {stage === 'transcript' ? (
        <>
          <input
            ref={audioInput}
            className="visually-hidden"
            type="file"
            tabIndex={-1}
            accept=".mp3,.m4a,.wav,.ogg,.flac,audio/*"
            onChange={(event) => void attachAudio(event.target.files?.[0])}
          />
          {hasSourceText && !detail.material.mediaId ? (
            <MaterialAudioActions
              materialId={detail.material.id}
              revisionId={detail.revision?.id}
              canSynthesize={segments.some(
                (segment) => !segment.excluded && !segment.source.metadata && segment.text.trim(),
              )}
              disabled={busy || recognitionBusy || processingBusy || stageChangeBusy}
              uploadBusy={audioBusy}
              onAttach={() => audioInput.current?.click()}
              onBusyChange={setTtsBusy}
              beforeSynthesize={async () => {
                if (!segmentsHaveUnsavedChanges() && detail.revision) return detail.revision.id;
                const saved = await saveRevision(false);
                if (!saved) throw new Error('请先保存文稿改动，再合成音频。');
                return saved.revisionId;
              }}
              onAudio={(next) => {
                setDetail(next);
                setSegments(next.segments.map(editableFromSegment));
                setNotice('语音合成完成，已为每句添加时间定位。');
              }}
            />
          ) : null}
          {hasSourceText && autosave.recovery ? (
            <LocalDraftRecoveryBar
              savedAt={autosave.recovery.savedAt}
              changed={autosave.recovery.changed}
              onRestore={autosave.restoreLocal}
              onDiscard={autosave.discardLocal}
            />
          ) : null}
          {hasSourceText ? (
            <LazyTranscriptReviewWorkspace
              materialId={detail.material.id}
              mediaId={detail.material.mediaId}
              audioUrl={detail.material.mediaId ? api.getMediaUrl(detail.material.mediaId) : null}
              loadWaveform={
                detail.material.mediaId
                  ? (signal) => api.getMediaWaveform(detail.material.mediaId!, signal)
                  : undefined
              }
              durationMs={detail.material.durationMs}
              revisionId={detail.revision?.id ?? null}
              revisionNumber={detail.revision?.revisionNumber ?? 1}
              transcriptKind={detail.revision?.transcriptKind ?? null}
              isSubtitleRevision={materialTaskList.tasks.some(
                (task) =>
                  task.type === 'subtitle_ocr' &&
                  ['succeeded', 'needs_review'].includes(task.status) &&
                  task.outputSummary?.fields?.revisionId === detail.revision?.id,
              )}
              segments={segments}
              activeSegmentId={activeSegmentId}
              disabled={busy || recognitionBusy || processingBusy || ttsBusy}
              busy={busy || ttsBusy}
              speechModel={speechModel}
              speechConfigured={speechProviderStatus === 'ready'}
              canComplete={Boolean(segments.length && !completionIssues.length)}
              hasUnsavedSegments={segmentsHaveUnsavedChanges()}
              autosaveStatus={autosave.status}
              segmentIdRemap={segmentIdRemap}
              timing={searchParams.get('timing') === 'manual'}
              onTranslationsImported={() => void refreshTranslationFlags()}
              onTimingChange={(on) =>
                setSearchParams(
                  (current) => {
                    const params = new URLSearchParams(current);
                    if (on) params.set('timing', 'manual');
                    else params.delete('timing');
                    return params;
                  },
                  { replace: true },
                )
              }
              onSaveAndSwitchRevision={saveAndSwitchRevision}
              onDiscardAndSwitchRevision={(id) => {
                autosave.discardLocal();
                switchRevision(id);
              }}
              onSelect={selectActiveSegment}
              onSegmentsChange={replaceReviewSegments}
              onConfirmCurrent={() => void confirmReviewSentence()}
              onConfirmSentences={(ids) => void confirmReviewSentences(ids)}
              onSaveDraft={() => saveRevision(false)}
              onComplete={() => void completeTranscript()}
              onOpenProcessing={() => {
                setProcessingSettingsOpen(true);
              }}
              onRecognitionBusyChange={setRecognitionBusy}
              onRegisterTranslationAwaitInFlight={registerTranslationAwait}
              onRegisterTranslationCommit={registerTranslationCommit}
              onRegisterTranslationDrafts={registerTranslationDrafts}
            />
          ) : (
            <LazyTranscriptAcquisition {...transcriptAcquisitionProps} hasTranscript={false} />
          )}
          {transcriptImportOpen ? (
            <LazyTranscriptImportDialog
              open={transcriptImportOpen}
              materialId={detail.material.id}
              revisionId={detail.material.currentRevisionId}
              canTime={Boolean(detail.material.mediaId)}
              onClose={() => setTranscriptImportOpen(false)}
            />
          ) : null}
          {hasSourceText && processingSettingsOpen ? (
            <LazyReviewProcessingDrawer
              open={processingSettingsOpen}
              onClose={() => setProcessingSettingsOpen(false)}
            >
              <MaterialProcessingPanel
                processingSettingsOpen={processingSettingsOpen}
                error={t(error)}
                processing={processing}
                setProcessingPreview={setProcessingPreview}
                busy={busy}
                recognitionBusy={recognitionBusy}
                processingBusy={processingBusy}
                detail={detail}
                alignOrTranscribe={alignOrTranscribe}
                hasSourceText={hasSourceText}
                previewBusy={previewBusy}
                previewProcessing={previewProcessing}
                processWithRules={processWithRules}
                processingPreview={processingPreview}
                materialId={materialId}
              />
            </LazyReviewProcessingDrawer>
          ) : null}
        </>
      ) : null}

      {showingClozePreview ? (
        <MaterialClozePreview
          clozePreviewRef={clozePreviewRef}
          error={t(error)}
          blanks={blanks}
          busy={busy}
          stageChangeBusy={stageChangeBusy}
          changeWorkflowStage={changeWorkflowStage}
          draftExercise={draftExercise}
          editGeneratedPreview={editGeneratedPreview}
          configureNewCloze={configureNewCloze}
          discardClozeDraft={discardClozeDraft}
          segments={segments}
          audioUrl={detail.material.mediaId ? api.getMediaUrl(detail.material.mediaId) : null}
        />
      ) : null}

      {stage === 'cloze' ? (
        <MaterialClozeEditor
          showingClozePreview={showingClozePreview}
          generationPending={generationPending}
          generationResultLoading={generationResultLoading}
          busy={busy}
          segments={segments}
          activeSegmentId={activeSegmentId}
          api={api}
          detail={detail}
          selectActiveSegment={selectActiveSegment}
          changeWorkflowStage={changeWorkflowStage}
          stage={stage}
          clozeEditorRef={clozeEditorRef}
          blanks={blanks}
          draftExercise={draftExercise}
          createManualExercise={createManualExercise}
          clozeMethod={clozeMethod}
          changeClozeMethod={changeClozeMethod}
          selectSentence={selectSentence}
          title={title}
          setTitle={setTitle}
          activeSegment={activeSegment}
          selectedBlanks={selectedBlanks}
          addWordBlanks={addWordBlanks}
          setBlanks={setBlanks}
          variantDraft={variantDraft}
          setVariantDraft={setVariantDraft}
          addAcceptedVariant={addAcceptedVariant}
          mode={mode}
          setMode={setMode}
          ratio={ratio}
          setRatio={setRatio}
          generation={generation}
          setGeneration={setGeneration}
          textProviderStatus={textProviderStatus}
          clozeModel={clozeModel}
          generationTaskError={generationTaskError}
          generationDetailError={generationDetailError}
          refreshActiveGeneration={refreshActiveGeneration}
          generationDetailResource={generationDetailResource}
          activeGenerationJob={activeGenerationJob}
          generationTaskId={generationTaskId}
          setSearchParams={setSearchParams}
          generationTask={generationTask}
          generationTaskLoading={generationTaskLoading}
          generationDetailLoading={generationDetailLoading}
          generateExercise={generateExercise}
          hasSourceText={hasSourceText}
        />
      ) : null}
      {savedVersion && stage !== 'transcript' ? (
        <div className="save-status">
          <Check size={14} />
          {t('当前文字版本已保存')}
        </div>
      ) : null}
    </div>
  );
}
