import { StudioSummary } from '../../components/studio-summary';
import { useCopy, useLanguage } from '../../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { TranslationImportOverwrite, TranslationImportTaskOutput } from '@listening/contracts';
import { translationApi } from '../../api/proposed';
import { taskApi } from '../../api/task-api';
import { TaskBanner } from './task-banner';
import { formatReviewTime } from './review-logic';
import { readTranslationImportOutput, translationImportSummary } from './translation-origin';
import {
  TranslationSourcePicker,
  useTranslationCapabilities,
  type TranslationSourceChoice,
} from './translation-source-picker';
import './review-workspace.css';
import './review-translation-import-dialog.css';

const OVERWRITE: Array<{ value: TranslationImportOverwrite; title: string; hint: string }> = [
  {
    value: 'empty_only',
    title: '只填没有译文的句子',
    hint: '已有的字幕、AI 和手动译文都不动。',
  },
  {
    value: 'replace_subtitle_and_model',
    title: '替换字幕和 AI 译文',
    hint: '手动改过的译文保留。',
  },
  {
    value: 'replace_all',
    title: '全部替换',
    hint: '包括手动改过的译文，按新字幕重写。',
  },
];

/**
 * Adds Chinese subtitles as the translation of an existing transcript: the English source and
 * its times stay as they are, and each Chinese cue lands on the sentence it overlaps most.
 */
export function ReviewTranslationImportDialog({
  open,
  materialId,
  revisionId,
  timedCount,
  untimedCount,
  blockedReason,
  onClose,
  onImported,
}: {
  open: boolean;
  materialId: string;
  revisionId: string;
  timedCount: number;
  untimedCount: number;
  /** Set while the transcript has unsaved edits: cues map onto the saved times. */
  blockedReason: string | null;
  onClose: () => void;
  onImported: (output: TranslationImportTaskOutput | null) => void;
}) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  const capabilities = useTranslationCapabilities(materialId);
  const [choice, setChoice] = useState<TranslationSourceChoice>({ kind: 'incomplete' });
  const [overwrite, setOverwrite] = useState<TranslationImportOverwrite>('empty_only');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [output, setOutput] = useState<TranslationImportTaskOutput | null>(null);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);

  async function start() {
    if (choice.kind !== 'source') return;
    setStarting(true);
    setError('');
    try {
      const { jobId } = await translationApi.importTranslations(revisionId, {
        source: choice.source,
        overwrite,
      });
      setJobId(jobId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导入译文没有开始');
    } finally {
      setStarting(false);
    }
  }

  async function finish(taskId: string, status: string) {
    setSettled(true);
    if (status !== 'succeeded' && status !== 'needs_review') return;
    let result: TranslationImportTaskOutput | null = null;
    try {
      result = readTranslationImportOutput((await taskApi.get(taskId)).output);
    } catch {
      // The banner already reports the task; the translations still refresh.
    }
    setOutput(result);
    onImported(result);
  }

  function again() {
    setJobId(null);
    setOutput(null);
    setSettled(false);
    setError('');
  }

  const ready = choice.kind === 'source' && !blockedReason && timedCount > 0;
  return (
    <dialog
      ref={dialog}
      className="review-import-dialog review-translation-import"
      aria-label={t('导入译文')}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div className="review-recognition-dialog__header">
        <h2>{t('导入译文')}</h2>
        <button type="button" className="icon-button" aria-label={t('关闭')} onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      <div className="review-import-dialog__body">
        {jobId ? (
          <>
            <TaskBanner
              taskId={jobId}
              title={t('导入译文')}
              successText={() => '译文已导入。'}
              onSettled={(task) => void finish(task.id, task.status)}
            />
            {output ? <ImportResult output={output} /> : null}
            {settled ? (
              <div className="review-translation-import__actions">
                <button
                  type="button"
                  className="button button--quiet button--small"
                  onClick={again}
                >
                  {t('换个来源再导入')}
                </button>
                <button
                  type="button"
                  className="button button--primary button--small"
                  onClick={onClose}
                >
                  {t('完成')}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p className="review-translation-import__lead">
              {t('只导入中文，英文原文和时间不变。每条中文字幕按时间放进重叠最多的一句。')}
              {untimedCount ? t(' 有 {0} 句还没有时间，不会填入。', undefined, [untimedCount]) : ''}
            </p>
            <TranslationSourcePicker
              name="translation-import-source"
              capabilities={capabilities}
              onChange={setChoice}
            />

            <fieldset className="review-translation-import__overwrite">
              <legend>{t('已有译文怎么办')}</legend>
              {OVERWRITE.map((item) => (
                <label key={item.value}>
                  <input
                    type="radio"
                    name="translation-import-overwrite"
                    checked={overwrite === item.value}
                    onChange={() => setOverwrite(item.value)}
                  />
                  <span>
                    <strong>{t(item.title)}</strong>
                    <small>{t(item.hint)}</small>
                  </span>
                </label>
              ))}
            </fieldset>

            {blockedReason ? (
              <p className="notice notice--neutral" role="status">
                {t(blockedReason)}
              </p>
            ) : !timedCount ? (
              <p className="notice notice--neutral" role="status">
                {t('句子都还没有时间，先对齐或手动打轴，译文才能按时间放进句子。')}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="inline-error">
                {t(error)}
              </p>
            ) : null}
            <div className="review-translation-import__actions">
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={onClose}
              >
                {t('取消')}
              </button>
              <button
                type="button"
                className="button button--primary button--small"
                disabled={!ready || starting}
                onClick={() => void start()}
              >
                {starting ? t('正在开始…') : t('开始导入')}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

function ImportResult({ output }: { output: TranslationImportTaskOutput }) {
  const { locale, t } = useLanguage();
  return (
    <section className="review-translation-import__result" aria-label={t('导入结果')}>
      <ul>
        {translationImportSummary(output, locale).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {output.unmatchedCues.length ? (
        <details open={output.unmatchedCues.length <= 8}>
          <StudioSummary>
            {t('没对上句子的字幕（{0} 条）', undefined, [output.unmatchedCues.length])}
          </StudioSummary>
          <p>{t('常见原因：片头片尾的字幕、句子还没打时间、或字幕整体有偏移。')}</p>
          <ol>
            {output.unmatchedCues.map((cue, index) => (
              <li key={index}>
                <time>
                  {formatReviewTime(cue.timeStartMs)}–{formatReviewTime(cue.timeEndMs)}
                </time>
                <span lang="zh-CN">{cue.text}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}
