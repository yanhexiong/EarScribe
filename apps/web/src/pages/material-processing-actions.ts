import type { useMaterialTasks } from '../features/transcript-workspace/use-task';
import { translationFields, type SpeechInput } from '../features/transcript-workspace/speech-input';
import type { ExerciseVersion, MaterialDetail } from '@listening/contracts';
import type { Dispatch, SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import type { ListeningApi } from '../api/http-api';
import { processingRequest } from '../api/processing';
import type { useMaterialProcessingOptions } from '../components/material-processing-options';
import { processingOptionsError } from '../components/material-processing-options';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import type { ProviderStatus } from '../lib/provider-status';
import type { RevisionSaver } from './material-revision-persistence';
interface ActionContext {
  recognitionBusy: boolean;
  transcriptionSubmission: string;
  processing: ReturnType<typeof useMaterialProcessingOptions>;
  setError: Dispatch<SetStateAction<string>>;
  detail: MaterialDetail | null;
  segments: EditableSegment[];
  speechProviderStatus: ProviderStatus;
  setTranscriptionSubmission: Dispatch<SetStateAction<string>>;
  saveRevision: RevisionSaver;
  segmentsHaveUnsavedChanges: () => boolean;
  savedVersion: string | null;
  draftExercise: ExerciseVersion | null;
  setBusy: Dispatch<SetStateAction<boolean>>;
  persistDraftBlanks: (
    currentDetail: MaterialDetail,
    currentBlanks: LocalBlank[],
    currentExercise: ExerciseVersion | null,
  ) => Promise<ExerciseVersion | null>;
  blanks: LocalBlank[];
  api: ListeningApi;
  materialTaskList: ReturnType<typeof useMaterialTasks>;
  setProcessingSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setPreviewBusy: Dispatch<SetStateAction<boolean>>;
  setProcessingPreview: Dispatch<SetStateAction<{ text: string; metadata?: unknown }[] | null>>;
  setProcessingBusy: Dispatch<SetStateAction<boolean>>;
  navigate: NavigateFunction;
}
export function createMaterialProcessingActions(context: ActionContext) {
  const {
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
  } = context;
  async function alignOrTranscribe(
    forceTranscribe = false,
    speechInput?: SpeechInput,
  ): Promise<string> {
    if (recognitionBusy || transcriptionSubmission) throw new Error('已有识别或处理任务正在运行。');
    const settingsError = processingOptionsError(processing.value);
    if (settingsError) {
      setError(settingsError);
      throw new Error(settingsError);
    }
    if (!detail?.material.mediaId) {
      const message = '先为这份材料添加音频，再开始转写或时间定位。';
      setError(message);
      throw new Error(message);
    }
    const transcribe = forceTranscribe;
    if (!transcribe && !segments.some((segment) => segment.text.trim())) {
      const message = '请先导入或填写原文，再使用本地算法对齐。';
      setError(message);
      throw new Error(message);
    }
    if (transcribe && speechProviderStatus !== 'ready') {
      const message =
        speechProviderStatus === 'unavailable'
          ? '无法读取语音服务配置，暂时不能自动转写。'
          : '请先配置语音服务，再从音频重新生成一份原文。';
      setError(message);
      throw new Error(message);
    }
    setTranscriptionSubmission('正在保存文稿修改…');
    let saved: Awaited<ReturnType<typeof saveRevision>> = null;
    if (segmentsHaveUnsavedChanges()) {
      saved = await saveRevision(false);
      if (!saved) {
        setTranscriptionSubmission('');
        throw new Error('无法保存当前文稿修改，请处理页面提示后重试。');
      }
    }
    const currentDetail = saved?.detail || detail;
    const targetRevisionId = saved?.revisionId || savedVersion || currentDetail.revision?.id;
    const exerciseBeforeSave = draftExercise;
    const exerciseFromSave = saved?.exerciseVersion;
    const rebaseAlreadyPersistedBlanks = Boolean(
      exerciseFromSave &&
      exerciseBeforeSave &&
      exerciseFromSave.id === exerciseBeforeSave.id &&
      exerciseFromSave.version > exerciseBeforeSave.version,
    );
    setBusy(true);
    setError('');
    try {
      const targetExercise = transcribe
        ? undefined
        : rebaseAlreadyPersistedBlanks
          ? exerciseFromSave!
          : await persistDraftBlanks(
              currentDetail,
              saved?.blanks || blanks,
              exerciseFromSave || exerciseBeforeSave,
            );
      setTranscriptionSubmission(transcribe ? '正在提交语音识别任务…' : '正在提交音频对齐任务…');
      const result = await api.alignMaterial(currentDetail.material.id, {
        materialRevisionId: targetRevisionId,
        transcribe,
        ...(speechInput
          ? {
              language: speechInput.language,
              chunkSeconds: speechInput.chunkSeconds,
              startMs: speechInput.startMs,
              endMs: speechInput.endMs,
              ...translationFields(speechInput),
            }
          : {}),
        exerciseVersionId: forceTranscribe ? undefined : targetExercise?.id,
        exerciseExpectedVersion: forceTranscribe ? undefined : targetExercise?.version,
        processingOptions: speechInput
          ? {
              ...processing.value!,
              splitOnCommas: speechInput.splitOnCommas,
              maxSentenceWords: speechInput.maxSentenceWords,
            }
          : processing.value!,
      });
      if (!result.jobId) throw new Error('音频处理任务没有返回编号。');
      void materialTaskList.refresh();
      if (!transcribe) {
        setProcessingSettingsOpen(false);
        setNotice('本地音频对齐任务已加入材料任务列表，可以离开本页。');
      }
      return result.jobId;
    } catch (reason) {
      const message =
        reason instanceof Error && reason.name === 'TimeoutError'
          ? '提交任务超时，请先到处理任务检查是否已创建。'
          : reason instanceof Error
            ? reason.message
            : '无法开始转写与定位';
      if (!speechInput) setError(message);
      throw new Error(message, { cause: reason });
    } finally {
      setTranscriptionSubmission('');
      setBusy(false);
    }
  }

  async function previewProcessing() {
    if (!processing.value || processingOptionsError(processing.value)) return;
    setPreviewBusy(true);
    setError('');
    try {
      const result = await processingRequest<{
        segments: Array<{ text: string; metadata?: unknown }>;
      }>('/text-processing/preview', {
        method: 'POST',
        body: JSON.stringify({
          text: segments.every((segment) => segment.text === segment.source.text)
            ? (detail?.revision?.correctedText ?? '')
            : segments.map((segment) => segment.text).join('\n\n'),
          processingOptions: processing.value,
        }),
      });
      setProcessingPreview(result.segments);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '预览失败');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function processWithRules() {
    const settingsError = processingOptionsError(processing.value);
    if (settingsError) {
      setError(settingsError);
      return;
    }
    if (!detail?.revision?.correctedText.trim()) {
      setError('先添加并保存原文，再设置本次清洗与切分。');
      return;
    }
    setProcessingBusy(true);
    setError('');
    setNotice('');
    try {
      const exerciseBeforeSave = draftExercise;
      let saved: Awaited<ReturnType<typeof saveRevision>> = null;
      if (!detail.revision || segmentsHaveUnsavedChanges()) {
        saved = await saveRevision(false);
        if (!saved) return;
      }
      const currentDetail = saved?.detail || detail;
      const targetRevisionId = saved?.revisionId || savedVersion || currentDetail.revision?.id;
      if (!targetRevisionId) throw new Error('原文版本未能保存，无法启动规则处理。');
      const exerciseFromSave = saved?.exerciseVersion;
      const rebaseAlreadyPersistedBlanks = Boolean(
        exerciseFromSave &&
        exerciseBeforeSave &&
        exerciseFromSave.id === exerciseBeforeSave.id &&
        exerciseFromSave.version > exerciseBeforeSave.version,
      );
      const targetExercise = rebaseAlreadyPersistedBlanks
        ? exerciseFromSave!
        : await persistDraftBlanks(
            currentDetail,
            saved?.blanks || blanks,
            exerciseFromSave || exerciseBeforeSave,
          );
      const task = await api.processMaterial(detail.material.id, {
        materialRevisionId: targetRevisionId,
        exerciseVersionId: targetExercise?.id,
        exerciseExpectedVersion: targetExercise?.version,
        processingOptions: processing.value!,
      });
      if (task.jobId) navigate('/jobs?task=' + encodeURIComponent(task.jobId));
      else setNotice('清洗与切分任务已提交。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法按规则处理材料');
    } finally {
      setProcessingBusy(false);
    }
  }
  return { alignOrTranscribe, previewProcessing, processWithRules };
}
