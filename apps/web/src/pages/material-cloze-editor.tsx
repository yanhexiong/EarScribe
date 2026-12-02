import { useWindowShortcuts } from '../lib/shortcut-settings';
import { useCopy } from '../i18n/context';
import type { TaskDetail } from '@listening/contracts';
import type {
  ExerciseMode,
  ExerciseVersion,
  MaterialDetail,
  TaskSummary,
} from '@listening/contracts';
import { Check, ChevronLeft, ChevronRight, LoaderCircle, Plus, Save, Sparkles } from 'lucide-react';
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import type { ListeningApi } from '../api/http-api';
import { ClozeMethodWorkspace, type ClozeMethod } from '../components/cloze-method-workspace';
import { ClozeSourcePanel } from '../components/cloze-source-panel';
import { SentenceClipButton } from '../components/sentence-clip-button';
import { type MaterialWorkflowStage } from '../components/material-workflow-navigation';
import { WordClozePicker, type SelectedWordRange } from '../components/word-cloze-picker';
import {
  GenerationOptions,
  type ClozeGenerationChoice,
} from '../features/transcript-workspace/generation-options';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import type { ProviderStatus } from '../lib/provider-status';
import { sentenceClip } from '../lib/sentence-clip';
import { useClipPlayer } from '../lib/use-clip-player';
import { ClozePreview } from './material-cloze-text';
import './material-cloze-viewport.css';
interface ViewProps {
  showingClozePreview: boolean;
  generationPending: boolean;
  generationResultLoading: boolean;
  busy: boolean;
  segments: EditableSegment[];
  activeSegmentId: string;
  api: ListeningApi;
  detail: MaterialDetail;
  selectActiveSegment: (segmentId: string) => void;
  changeWorkflowStage: (nextStage: MaterialWorkflowStage) => Promise<void>;
  stage: MaterialWorkflowStage;
  clozeEditorRef: RefObject<HTMLElement | null>;
  blanks: LocalBlank[];
  draftExercise: ExerciseVersion | null;
  createManualExercise: () => Promise<void>;
  clozeMethod: ClozeMethod;
  changeClozeMethod: (method: ClozeMethod) => void;
  selectSentence: (direction: -1 | 1) => void;
  title: string;
  setTitle: Dispatch<SetStateAction<string>>;
  activeSegment: EditableSegment | undefined;
  selectedBlanks: LocalBlank[];
  addWordBlanks: (ranges: SelectedWordRange[]) => void;
  setBlanks: Dispatch<SetStateAction<LocalBlank[]>>;
  variantDraft: string;
  setVariantDraft: Dispatch<SetStateAction<string>>;
  addAcceptedVariant: (blankIndex: number) => void;
  mode: ExerciseMode;
  setMode: Dispatch<SetStateAction<ExerciseMode>>;
  ratio: number;
  setRatio: Dispatch<SetStateAction<number>>;
  generation: ClozeGenerationChoice;
  setGeneration: Dispatch<SetStateAction<ClozeGenerationChoice>>;
  textProviderStatus: ProviderStatus;
  clozeModel: string;
  generationTaskError: string;
  generationDetailError: string;
  refreshActiveGeneration: () => Promise<void>;
  generationDetailResource: {
    state:
      | { status: 'loading'; key: string }
      | { status: 'loaded'; key: string; detail: TaskDetail }
      | { status: 'error'; key: string; message: string }
      | { status: 'idle' };
    retry: () => void;
  };
  activeGenerationJob: TaskSummary | null;
  generationTaskId: string | null;
  setSearchParams: SetURLSearchParams;
  generationTask: TaskDetail | null;
  generationTaskLoading: boolean;
  generationDetailLoading: boolean;
  generateExercise: () => Promise<void>;
  hasSourceText: boolean;
}
export function MaterialClozeEditor({
  showingClozePreview,
  generationPending,
  generationResultLoading,
  busy,
  segments,
  activeSegmentId,
  api,
  detail,
  selectActiveSegment,
  changeWorkflowStage,
  stage,
  clozeEditorRef,
  blanks,
  draftExercise,
  createManualExercise,
  clozeMethod,
  changeClozeMethod,
  selectSentence,
  title,
  setTitle,
  activeSegment,
  selectedBlanks,
  addWordBlanks,
  setBlanks,
  variantDraft,
  setVariantDraft,
  addAcceptedVariant,
  mode,
  setMode,
  ratio,
  setRatio,
  generation,
  setGeneration,
  textProviderStatus,
  clozeModel,
  generationTaskError,
  generationDetailError,
  refreshActiveGeneration,
  generationDetailResource,
  activeGenerationJob,
  generationTaskId,
  setSearchParams,
  generationTask,
  generationTaskLoading,
  generationDetailLoading,
  generateExercise,
  hasSourceText,
}: ViewProps) {
  const t = useCopy();
  const audioUrl = detail.material.mediaId ? api.getMediaUrl(detail.material.mediaId) : null;
  const clipPlayer = useClipPlayer(audioUrl);
  useWindowShortcuts(
    {
      'cloze.manual': () => changeClozeMethod('manual'),
      'cloze.automatic': () => changeClozeMethod('automatic'),
      ...(clozeMethod === 'manual' && blanks.length
        ? {
            'cloze.save': () => void createManualExercise(),
          }
        : {}),
    },
    stage === 'cloze' &&
      !showingClozePreview &&
      !busy &&
      !generationPending &&
      !generationResultLoading,
  );
  useEffect(() => {
    if (showingClozePreview) clipPlayer.stop();
  }, [clipPlayer.stop, showingClozePreview]);
  useEffect(() => {
    clipPlayer.stop();
  }, [activeSegmentId, clipPlayer.stop]);

  return (
    <fieldset
      className="material-authoring-controls"
      hidden={showingClozePreview}
      disabled={generationPending || generationResultLoading || busy}
    >
      <div className="editor-workspace editor-workspace--cloze">
        <ClozeSourcePanel
          cues={segments
            .filter((segment) => !segment.excluded && !segment.source.metadata)
            .map((segment) => ({
              id: segment.id,
              text: segment.text,
              startMs: segment.startMs,
              endMs: segment.endMs,
              ordinal: segments.findIndex((entry) => entry.id === segment.id) + 1,
            }))}
          activeId={activeSegmentId}
          audioUrl={api.getMediaUrl(detail.material.mediaId!)}
          onSelect={selectActiveSegment}
          onEditTranscript={() => void changeWorkflowStage('transcript')}
          hidden={showingClozePreview}
          disabled={busy || generationPending || generationResultLoading}
        />
        {stage === 'cloze' ? (
          <aside className="editor-side" ref={clozeEditorRef} tabIndex={-1}>
            {blanks.length > 0 ? (
              <div className="cloze-edit-return">
                <span>
                  {draftExercise
                    ? t('调整完成后查看整份效果；也可以更换生成方式。')
                    : t('选词完成后保存并查看整份效果。')}
                </span>
                <button
                  className="button button--outline button--small"
                  type="button"
                  disabled={busy || generationPending || generationResultLoading}
                  onClick={() => void createManualExercise()}
                >
                  {draftExercise ? t('返回挖空预览') : t('完成并预览')}
                </button>
              </div>
            ) : null}
            <ClozeMethodWorkspace
              value={clozeMethod}
              onChange={changeClozeMethod}
              blankCount={blanks.length}
              generating={generationPending || generationResultLoading}
              hidden={showingClozePreview}
              manual={
                <>
                  <p className="editor-description">
                    {draftExercise
                      ? t('保留已有挖空，也可以移除不合适的空格或补充新的空格。')
                      : t('逐词点选当前句的挖空对象。需要修改原文或音频定位时，返回第一阶段校对。')}
                  </p>
                  <div className="sentence-navigation" role="group" aria-label={t('逐句编辑导航')}>
                    <button
                      className="button button--quiet button--small"
                      type="button"
                      aria-label={t('上一句')}
                      data-tooltip={t('上一句（Alt + ↑）')}
                      onClick={() => selectSentence(-1)}
                      disabled={
                        segments
                          .filter((segment) => !segment.source.metadata && !segment.excluded)
                          .findIndex((segment) => segment.id === activeSegmentId) <= 0
                      }
                    >
                      <ChevronLeft size={15} />
                      {t('上一句')}
                    </button>
                    <span>
                      {t('第 {0} / {1} 句', undefined, [
                        segments.findIndex((segment) => segment.id === activeSegmentId) + 1,
                        segments.length,
                      ])}
                    </span>
                    <button
                      className="button button--quiet button--small"
                      type="button"
                      aria-label={t('下一句')}
                      data-tooltip={t('下一句（Alt + ↓）')}
                      onClick={() => selectSentence(1)}
                      disabled={
                        segments
                          .filter((segment) => !segment.source.metadata && !segment.excluded)
                          .findIndex((segment) => segment.id === activeSegmentId) >=
                        segments.filter((segment) => !segment.source.metadata && !segment.excluded)
                          .length -
                          1
                      }
                    >
                      <ChevronRight size={15} />
                      {t('下一句')}
                    </button>
                  </div>
                  <label className="field-label exercise-title-field">
                    {t('练习名称')}
                    <input value={title} onChange={(event) => setTitle(event.target.value)} />
                  </label>
                  {activeSegment ? (
                    <>
                      <div className="active-segment-label">{t('当前片段')}</div>
                      {activeSegment.source.metadata ? (
                        <div className="metadata-cloze-guard">
                          <strong>{t('材料元数据')}</strong>
                          <span>
                            {t('{0}：{1}', '{0}: {1}', [
                              activeSegment.source.metadata.key,
                              activeSegment.text,
                            ])}
                          </span>
                          <small>{t('元数据会保留在原文版本中，但不能加入听写挖空。')}</small>
                        </div>
                      ) : null}
                      <WordClozePicker
                        key={activeSegment.id + ':' + activeSegment.text}
                        text={activeSegment.text}
                        blanks={selectedBlanks}
                        disabled={Boolean(activeSegment.source.metadata) || activeSegment.excluded}
                        onAdd={addWordBlanks}
                      />
                      <div className="cloze-preview">
                        <div className="cloze-preview__head">
                          <div className="eyebrow">{t('预览')}</div>
                          <SentenceClipButton
                            audioAvailable={Boolean(
                              audioUrl && !activeSegment.excluded && !activeSegment.source.metadata,
                            )}
                            sentenceNumber={activeSegment.source.ordinal + 1}
                            range={sentenceClip(activeSegment)}
                            playing={clipPlayer.playingId === activeSegment.id}
                            disabled={busy || generationPending || generationResultLoading}
                            onToggle={() => {
                              const range = sentenceClip(activeSegment);
                              if (range) clipPlayer.toggleClip(activeSegment.id, range);
                            }}
                          />
                        </div>
                        <p>
                          <ClozePreview text={activeSegment.text} blanks={selectedBlanks} />
                        </p>
                        {clipPlayer.error ? (
                          <p className="sentence-clip-error" role="alert">
                            {t(clipPlayer.error)}
                          </p>
                        ) : null}
                        {audioUrl ? (
                          <audio
                            ref={clipPlayer.audioRef}
                            src={audioUrl}
                            preload="metadata"
                            hidden
                            aria-hidden="true"
                            data-testid="cloze-clip-audio"
                          />
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <div className="quiet-empty">{t('选择一个片段后开始挖空。')}</div>
                  )}
                  {selectedBlanks.map((blank) => {
                    const globalIndex = blanks.indexOf(blank);
                    return (
                      <div
                        className="blank-edit-row"
                        key={blank.segmentId + ':' + blank.startOffset}
                      >
                        <div className="blank-edit-main">
                          <strong>{blank.answer}</strong>
                          {blank.selection?.reasons.length ? (
                            <span className="blank-reasons" aria-label={t('挖空理由')}>
                              {blank.selection.reasons.map((reason) => (
                                <span key={reason}>{t(reason)}</span>
                              ))}
                            </span>
                          ) : null}
                          <button
                            className="plain-danger"
                            onClick={() =>
                              setBlanks((current) => current.filter((item) => item !== blank))
                            }
                          >
                            {t('移除')}
                          </button>
                        </div>
                        <div className="variant-input-row">
                          <input
                            value={variantDraft}
                            onChange={(event) => setVariantDraft(event.target.value)}
                            placeholder={t('可接受答案变体，用逗号分隔')}
                            aria-label={t('可接受答案变体')}
                          />
                          <button
                            className="icon-button"
                            data-tooltip={t('添加变体')}
                            aria-label={t('添加变体')}
                            onClick={() => addAcceptedVariant(globalIndex)}
                          >
                            <Plus size={15} />
                          </button>
                        </div>
                        {blank.acceptedAnswers.length ? (
                          <div className="variant-list">
                            {blank.acceptedAnswers.map((variant) => (
                              <span key={variant}>
                                {variant}
                                <button
                                  className="icon-button"
                                  onClick={() =>
                                    setBlanks((current) =>
                                      current.map((item) =>
                                        item === blank
                                          ? {
                                              ...item,
                                              acceptedAnswers: item.acceptedAnswers.filter(
                                                (value) => value !== variant,
                                              ),
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                  aria-label={t('移除 {0}', undefined, [variant])}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  <div className="editor-actions">
                    <button
                      className="button button--primary button--full"
                      onClick={() => void createManualExercise()}
                      disabled={busy || blanks.length === 0}
                    >
                      {busy ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}
                      {draftExercise ? t('更新练习草稿') : t('保存为练习草稿')}
                    </button>
                    {draftExercise ? (
                      <button
                        className="button button--outline button--full exercise-publish-button"
                        onClick={() => void changeWorkflowStage('overview')}
                        disabled={busy || detail.revision?.status !== 'ready'}
                      >
                        <Check size={16} />
                        {t('前往总览并生成')}
                      </button>
                    ) : null}
                    <div className="editor-subnote">
                      {draftExercise
                        ? t('练习草稿 v{0} · {1}', undefined, [
                            draftExercise.version,
                            detail.revision?.status === 'ready'
                              ? '完成挖空后前往总览生成学习材料。'
                              : '先校对并发布原文。',
                          ])
                        : t('每个短语空作为一题，错误按错空计数。')}
                    </div>
                  </div>
                </>
              }
              automatic={
                <>
                  <GenerationOptions
                    mode={mode}
                    onModeChange={setMode}
                    ratio={ratio}
                    onRatioChange={setRatio}
                    generation={generation}
                    onGenerationChange={setGeneration}
                    textProviderStatus={textProviderStatus}
                    clozeModel={clozeModel}
                  />
                  {generationTaskError || generationDetailError ? (
                    <div className="material-generation-task-error" role="alert">
                      <span>{t(generationTaskError) || t(generationDetailError)}</span>
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => {
                          void refreshActiveGeneration();
                          generationDetailResource.retry();
                        }}
                      >
                        {t('重试读取任务')}
                      </button>
                    </div>
                  ) : null}
                  {activeGenerationJob && !generationTaskId ? (
                    <div className="material-generation-task-active" role="status">
                      <LoaderCircle size={15} className="spin" />
                      <span>{activeGenerationJob.stage || t('这份材料的挖空任务正在处理。')}</span>
                      <button
                        type="button"
                        className="text-link"
                        onClick={() =>
                          setSearchParams(
                            (current) => {
                              const params = new URLSearchParams(current);
                              params.set('generationTask', activeGenerationJob.id);
                              return params;
                            },
                            { replace: true },
                          )
                        }
                      >
                        {t('在本页查看结果')}
                      </button>
                    </div>
                  ) : null}
                  {generationTask && ['failed', 'cancelled'].includes(generationTask.status) ? (
                    <div className="notice notice--error" role="alert">
                      {(generationTask.error == null
                        ? generationTask.error
                        : t(generationTask.error)) ||
                        generationTask.stage ||
                        t('挖空生成已停止，可重新生成。')}
                    </div>
                  ) : null}
                  {generationPending || generationResultLoading ? (
                    <div className="material-generation-task-active" role="status">
                      <LoaderCircle size={15} className="spin" />
                      {generationResultLoading
                        ? t('正在载入挖空预览…')
                        : generationTask?.stage || t('挖空任务已提交，正在准备…')}
                    </div>
                  ) : null}
                  {generationTaskLoading || generationDetailLoading ? (
                    <p className="editor-subnote">{t('正在检查本材料的挖空任务…')}</p>
                  ) : null}
                  <button
                    className="button button--primary button--full"
                    onClick={() => void generateExercise()}
                    disabled={
                      busy ||
                      generationTaskLoading ||
                      generationDetailLoading ||
                      Boolean(generationTaskError) ||
                      Boolean(generationDetailError) ||
                      Boolean(activeGenerationJob) ||
                      generationPending ||
                      generationResultLoading ||
                      !hasSourceText ||
                      (generation.method === 'ai' && textProviderStatus !== 'ready')
                    }
                  >
                    <Sparkles size={16} />
                    {generationPending || generationResultLoading
                      ? t('正在生成预览…')
                      : t('生成挖空预览')}
                  </button>
                  {!hasSourceText ? (
                    <p className="editor-subnote">
                      {t('请先添加并保存原文。挖空生成本身不会启动语音转写。')}
                    </p>
                  ) : (
                    <p className="editor-subnote">
                      {t('生成后在本页预览，再选择手动调整或查看总览。')}
                    </p>
                  )}
                  {!blanks.length && !generationPending ? (
                    <p className="editor-subnote">
                      {t('尚未生成挖空。生成完成后将直接展示整份挖空效果。')}
                    </p>
                  ) : null}
                </>
              }
            />
          </aside>
        ) : null}
      </div>
    </fieldset>
  );
}
