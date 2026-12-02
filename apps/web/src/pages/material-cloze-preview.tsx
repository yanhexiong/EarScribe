import { useLanguage } from '../i18n/context';
import type { ExerciseVersion } from '@listening/contracts';
import { countWords } from '@listening/contracts';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useState, type RefObject } from 'react';
import { ErrorState } from '../components/feedback';
import { SentenceClipButton } from '../components/sentence-clip-button';
import { type MaterialWorkflowStage } from '../components/material-workflow-navigation';
import type {
  EditableTranscriptSegment as EditableSegment,
  EditableTranscriptBlank as LocalBlank,
} from '../features/transcript-workspace/review-workspace-types';
import { ClozePreview } from './material-cloze-text';
import { sentenceClip } from '../lib/sentence-clip';
import { useClipPlayer } from '../lib/use-clip-player';
import {
  describeGenerationSettings,
  type ClozeGenerationMethod,
} from '../features/transcript-workspace/generation-options';
interface ViewProps {
  clozePreviewRef: RefObject<HTMLElement | null>;
  error: string;
  blanks: LocalBlank[];
  busy: boolean;
  stageChangeBusy: boolean;
  changeWorkflowStage: (nextStage: MaterialWorkflowStage) => Promise<void>;
  draftExercise: ExerciseVersion | null;
  editGeneratedPreview: (segmentId?: string) => void;
  configureNewCloze: (method?: ClozeGenerationMethod) => void;
  discardClozeDraft: () => Promise<void>;
  segments: EditableSegment[];
  audioUrl: string | null;
}
export function MaterialClozePreview({
  clozePreviewRef,
  error,
  blanks,
  busy,
  stageChangeBusy,
  changeWorkflowStage,
  draftExercise,
  editGeneratedPreview,
  configureNewCloze,
  discardClozeDraft,
  segments,
  audioUrl,
}: ViewProps) {
  const { locale, t } = useLanguage();
  const [showAnswers, setShowAnswers] = useState(false);
  const clipPlayer = useClipPlayer(audioUrl);
  return (
    <section
      className="editor-panel cloze-generation-preview"
      aria-label={t('挖空预览')}
      ref={clozePreviewRef}
      tabIndex={-1}
    >
      {error ? <ErrorState message={t(error)} /> : null}
      <div className="cloze-generation-preview__heading">
        <div>
          <h2>
            {t('挖空预览 ')}
            <span data-testid="cloze-blank-count">{t('{0} 空', undefined, [blanks.length])}</span>
          </h2>
          <p>
            {t('已挖空 {0} 处 · 隐藏 {1} 个词', undefined, [
              blanks.length,
              blanks.reduce((total, blank) => total + countWords(blank.answer), 0),
            ])}
          </p>
        </div>
        <div className="cloze-generation-preview__heading-actions">
          <button
            className="button button--quiet button--small"
            type="button"
            aria-pressed={showAnswers}
            onClick={() => setShowAnswers((visible) => !visible)}
          >
            {showAnswers ? (
              <EyeOff size={15} aria-hidden="true" />
            ) : (
              <Eye size={15} aria-hidden="true" />
            )}
            {showAnswers ? t('隐藏答案') : t('显示答案')}
          </button>
          <button
            className="button button--primary"
            type="button"
            disabled={busy || stageChangeBusy}
            onClick={() => void changeWorkflowStage('overview')}
          >
            {t('查看总览 ')}
            <ArrowRight size={15} />
          </button>
        </div>
      </div>
      {clipPlayer.error ? (
        <p className="sentence-clip-error" role="alert">
          {t(clipPlayer.error)}
        </p>
      ) : null}
      <p className="editor-subnote">
        {t('{0} · 检查下方整份效果，可逐句调整或换一种方式重新制作。', undefined, [
          describeGenerationSettings(draftExercise?.generationSettings, locale),
        ])}
      </p>
      <div className="cloze-generation-preview__actions">
        <button
          className="button button--outline button--small"
          type="button"
          disabled={busy}
          onClick={() => editGeneratedPreview()}
        >
          {t('手动调整挖空')}
        </button>
        <button
          className="button button--outline button--small"
          type="button"
          disabled={busy}
          onClick={() => configureNewCloze()}
        >
          {t('重新生成')}
        </button>
        <button
          className="button button--outline button--small"
          type="button"
          disabled={busy}
          onClick={() => configureNewCloze('ai')}
        >
          {t('改用 AI 挖空')}
        </button>
        {draftExercise && ['draft', 'needs_review'].includes(draftExercise.status) ? (
          <button
            className="button button--quiet button--small"
            type="button"
            disabled={busy}
            onClick={() => void discardClozeDraft()}
          >
            {t('放弃此方案')}
          </button>
        ) : null}
      </div>
      <div className="cloze-generation-preview__sentences">
        {segments
          .filter((segment) => !segment.excluded && !segment.source.metadata)
          .map((segment) => (
            <article key={segment.id} data-testid="cloze-preview-sentence">
              <div className="cloze-generation-preview__sentence-head">
                <div className="cloze-generation-preview__sentence-info">
                  <span>
                    {t('原文第 {0} 句', 'Original sentence {0}', [segment.source.ordinal + 1])}
                  </span>
                  <SentenceClipButton
                    audioAvailable={Boolean(audioUrl)}
                    sentenceNumber={segment.source.ordinal + 1}
                    range={sentenceClip(segment)}
                    playing={clipPlayer.playingId === segment.id}
                    disabled={busy || stageChangeBusy}
                    onToggle={() => {
                      const range = sentenceClip(segment);
                      if (range) clipPlayer.toggleClip(segment.id, range);
                    }}
                  />
                </div>
                <button
                  className="button button--quiet button--small"
                  type="button"
                  disabled={busy}
                  aria-label={t('调整原文第 {0} 句的挖空', undefined, [segment.source.ordinal + 1])}
                  onClick={() => editGeneratedPreview(segment.id)}
                >
                  {t('调整挖空')}
                </button>
              </div>
              <p>
                <ClozePreview
                  text={segment.text}
                  blanks={blanks.filter((blank) => blank.segmentId === segment.id)}
                  showAnswers={showAnswers}
                />
              </p>
            </article>
          ))}
      </div>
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
    </section>
  );
}
