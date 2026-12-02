import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { useRef, type ChangeEvent, type Ref } from 'react';
import { Check, Eraser, Merge, RotateCcw, Split, Trash2, X } from 'lucide-react';
import type { ReviewSentence } from './review-logic';
import { TimecodeInput } from '../../components/timecode-input';
import './review-workspace.css';

export interface ReviewCurrentEditorProps {
  sentence: ReviewSentence | null;
  textAreaRef?: Ref<HTMLTextAreaElement>;
  referenceFrameUrl?: string;
  translationDraft: string;
  translationState: string;
  translationPending?: boolean;
  translationSplitProposal?: { firstText: string };
  disabled?: boolean;
  busy?: boolean;
  startValid: boolean;
  endValid: boolean;
  timecodeResetToken: number;
  onTextChange: (text: string) => void;
  onTranslationChange: (value: string) => void;
  onTranslationSave: () => void;
  onFirstTranslationChange?: (value: string) => void;
  onConfirmTranslationSplit?: () => void;
  onTranslate?: () => void;
  onTimeChange: (side: 'start' | 'end', milliseconds: number | null) => void;
  onTimeValidity: (side: 'start' | 'end', valid: boolean) => void;
  onTimeStep: (side: 'start' | 'end', amountMs: number) => void;
  onConfirm: () => void;
  onSplit: () => void;
  onMerge: () => void;
  onMergePrevious: () => void;
  canMergeNext: boolean;
  canMergePrevious: boolean;
  onExclude: () => void;
  onClearTime: () => void;
  onDelete: () => void;
  canDelete: boolean;
  onRecognize: () => void;
  onHelp: () => void;
}

export function ReviewCurrentEditor({
  sentence,
  textAreaRef,
  referenceFrameUrl,
  translationDraft,
  translationState,
  translationPending = false,
  translationSplitProposal,
  disabled = false,
  busy = false,
  startValid,
  endValid,
  timecodeResetToken,
  onTextChange,
  onTranslationChange,
  onTranslationSave,
  onFirstTranslationChange,
  onConfirmTranslationSplit,
  onTranslate,
  onTimeChange,
  onTimeValidity,
  onTimeStep,
  onConfirm,
  onSplit,
  onMerge,
  onMergePrevious,
  canMergeNext,
  canMergePrevious,
  onExclude,
  onClearTime,
  onDelete,
  canDelete,
  onRecognize,
  onHelp,
}: ReviewCurrentEditorProps) {
  const t = useCopy();
  const moreMenu = useRef<HTMLDetailsElement>(null);

  if (!sentence) return null;

  function updateTranslation(event: ChangeEvent<HTMLTextAreaElement>) {
    onTranslationChange(event.target.value);
  }

  return (
    <section className="review-current-editor" aria-label={t('当前句编辑')}>
      <div className="review-current-editor__heading">
        <div>
          <h2>{t('当前句 · 第 {0} 句', undefined, [sentence.ordinal])}</h2>
        </div>
        {sentence.reviewMessage && sentence.reviewMessage !== '译文待补' ? (
          <span
            className="review-current-editor__status"
            role="status"
            data-tooltip={t(sentence.reviewMessage)}
          >
            {t(sentence.reviewMessage)}
          </span>
        ) : null}
        <div className="review-current-editor__tools">
          <button
            type="button"
            className="text-link review-current-editor__shortcut-link"
            aria-label={t('查看快捷键帮助')}
            data-tooltip={t('查看快捷键帮助')}
            onClick={onHelp}
          >
            {t('快捷键 ?')}
          </button>
        </div>
      </div>
      <label className="review-current-editor__field">
        <span className="review-current-editor__field-heading">{t('原文')}</span>
        <textarea
          ref={textAreaRef}
          aria-label={t('本句原文')}
          lang="en"
          value={sentence.text}
          disabled={disabled || busy || sentence.excluded}
          rows={Math.min(6, Math.max(1, Math.ceil(sentence.text.length / 90)))}
          onChange={(event) => onTextChange(event.target.value)}
        />
      </label>
      <label className="review-current-editor__field">
        <span className="review-current-editor__field-heading">
          <span>{t('译文')}</span>
          <small role="status">{t(translationState)}</small>
        </span>
        <textarea
          aria-label={t('本句中文译文')}
          lang="zh-CN"
          value={translationDraft}
          disabled={disabled || busy || sentence.excluded}
          rows={Math.max(1, Math.min(4, Math.ceil(translationDraft.length / 24)))}
          placeholder={t('添加本句译文')}
          onChange={updateTranslation}
          onBlur={onTranslationSave}
        />
        {translationPending ? (
          <div className="review-current-editor__translation-missing">
            <small role="status">
              {sentence.translation?.trim() ? t('译文待复核') : t('译文待补')}
            </small>
            <button
              type="button"
              className="text-link"
              disabled={disabled || busy}
              onClick={onTranslate}
            >
              {sentence.translation?.trim() ? t('重新翻译') : t('翻译这句')}
            </button>
          </div>
        ) : null}
      </label>
      {translationSplitProposal ? (
        <div
          className="review-current-editor__translation-proposal"
          role="group"
          aria-label={t('译文拆分提议')}
        >
          <strong>{t('译文拆分提议')}</strong>
          <label>
            {t('前半句译文')}
            <textarea
              value={translationSplitProposal.firstText}
              rows={2}
              disabled={disabled || busy}
              onChange={(event) => onFirstTranslationChange?.(event.target.value)}
            />
          </label>
          <small>{t('后半句译文可在上方中文译文中修改')}</small>
          <button
            type="button"
            className="button button--outline button--small"
            disabled={disabled || busy}
            onClick={onConfirmTranslationSplit}
          >
            {t('确认译文拆分')}
          </button>
        </div>
      ) : null}
      <div className="review-current-editor__times">
        <div className="review-current-editor__time-field">
          <TimecodeInput
            key={sentence.id + ':start'}
            resetToken={timecodeResetToken}
            label={t('本句开始时间')}
            visibleLabel="开始"
            valueMs={sentence.startMs}
            disabled={disabled || busy || sentence.excluded}
            onValidityChange={(valid) => onTimeValidity('start', valid)}
            onChange={(value) => onTimeChange('start', value)}
          />
          <button
            type="button"
            className="icon-button"
            aria-label={t('开始时间减 0.1 秒')}
            data-tooltip={t('减 0.1 秒（Shift 点击为 1 秒）')}
            disabled={disabled || busy || sentence.excluded}
            onClick={(event) => onTimeStep('start', event.shiftKey ? -1000 : -100)}
          >
            −
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('开始时间加 0.1 秒')}
            data-tooltip={t('加 0.1 秒（Shift 点击为 1 秒）')}
            disabled={disabled || busy || sentence.excluded}
            onClick={(event) => onTimeStep('start', event.shiftKey ? 1000 : 100)}
          >
            +
          </button>
          {!startValid ? <small role="alert">{t('时间格式无效')}</small> : null}
        </div>
        <div className="review-current-editor__time-field">
          <TimecodeInput
            key={sentence.id + ':end'}
            resetToken={timecodeResetToken}
            label={t('本句结束时间')}
            visibleLabel="结束"
            valueMs={sentence.endMs}
            disabled={disabled || busy || sentence.excluded}
            onValidityChange={(valid) => onTimeValidity('end', valid)}
            onChange={(value) => onTimeChange('end', value)}
          />
          <button
            type="button"
            className="icon-button"
            aria-label={t('结束时间减 0.1 秒')}
            data-tooltip={t('减 0.1 秒（Shift 点击为 1 秒）')}
            disabled={disabled || busy || sentence.excluded}
            onClick={(event) => onTimeStep('end', event.shiftKey ? -1000 : -100)}
          >
            −
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('结束时间加 0.1 秒')}
            data-tooltip={t('加 0.1 秒（Shift 点击为 1 秒）')}
            disabled={disabled || busy || sentence.excluded}
            onClick={(event) => onTimeStep('end', event.shiftKey ? 1000 : 100)}
          >
            +
          </button>
          {!endValid ? <small role="alert">{t('时间格式无效')}</small> : null}
        </div>
      </div>
      {referenceFrameUrl ? (
        <details className="review-current-editor__reference">
          <StudioSummary>{t('本句参考画面 · 按时间取样')}</StudioSummary>
          <figure className="review-current-editor__reference-frame">
            <img
              src={referenceFrameUrl}
              alt={t('第 {0} 句参考画面', undefined, [sentence.ordinal])}
            />
          </figure>
        </details>
      ) : null}
      <div className="review-current-editor__actions">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={disabled || busy || !startValid || !endValid || sentence.excluded}
          onClick={onConfirm}
          data-tooltip={t('Enter：确认并跳到下一句')}
        >
          <Check size={15} />
          {t(' 确认并下一句')}
        </button>
        <button
          type="button"
          className="button button--outline button--small"
          disabled={disabled || busy || sentence.excluded}
          onClick={onSplit}
          data-tooltip={t('S：在播放头拆分')}
        >
          <Split size={15} />
          {t(' 拆分')}
        </button>
        <button
          type="button"
          className="button button--outline button--small"
          disabled={disabled || busy || sentence.excluded || !canMergeNext}
          onClick={onMerge}
          data-tooltip={t('M：合并下一句')}
        >
          <Merge size={15} />
          {t(' 合并下一句')}
        </button>
        <details ref={moreMenu} className="review-current-editor__more">
          <StudioSummary
            className="button button--quiet button--small"
            aria-label={t('更多句子操作')}
          >
            ···
          </StudioSummary>
          <div role="menu">
            <button
              className="button button--quiet button--small"
              type="button"
              role="menuitem"
              onClick={() => {
                moreMenu.current?.removeAttribute('open');
                onRecognize();
              }}
              disabled={busy}
            >
              {t('重新识别此句…')}
            </button>
            <button
              className="button button--quiet button--small"
              type="button"
              role="menuitem"
              onClick={() => {
                moreMenu.current?.removeAttribute('open');
                onMergePrevious();
              }}
              disabled={busy || !canMergePrevious}
            >
              <Merge size={14} />
              {t(' 合并上一句')}
            </button>
            <button
              className="button button--quiet button--small"
              type="button"
              role="menuitem"
              onClick={() => {
                moreMenu.current?.removeAttribute('open');
                onClearTime();
              }}
              disabled={busy}
            >
              <Eraser size={14} />
              {t(' 清除时间')}
            </button>
            <button
              className="button button--quiet button--small"
              type="button"
              role="menuitem"
              onClick={() => {
                moreMenu.current?.removeAttribute('open');
                onExclude();
              }}
              disabled={busy}
            >
              {sentence?.excluded ? (
                <>
                  <RotateCcw size={14} />
                  {t(' 恢复句子')}
                </>
              ) : (
                <>
                  <X size={14} />
                  {t(' 排除句子')}
                </>
              )}
            </button>
            <button
              className="button button--quiet button--small"
              type="button"
              role="menuitem"
              onClick={() => {
                moreMenu.current?.removeAttribute('open');
                onDelete();
              }}
              disabled={busy || !canDelete}
            >
              <Trash2 size={14} />
              {t(' 删除句子')}
            </button>
          </div>
        </details>
      </div>
    </section>
  );
}
