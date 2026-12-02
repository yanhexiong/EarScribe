import { useCopy } from '../../i18n/context';
import { FileInput, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { TaskSummary } from '@listening/contracts';
import type { RevisionTranslations } from '../../api/proposed';
import type { ReviewSentence } from './review-logic';

export function ReviewTranslationTools({
  sentences,
  data,
  error,
  starting,
  task,
  onGenerateMissing,
  onImport,
  onCancel,
}: {
  sentences: ReviewSentence[];
  data: RevisionTranslations | null;
  error: string;
  starting: boolean;
  task: TaskSummary | null | undefined;
  onGenerateMissing: (segmentIds: string[]) => void;
  /** Chinese subtitles from another source than the transcript. */
  onImport?: () => void;
  onCancel: () => void;
}) {
  const t = useCopy();
  const active = Boolean(task && ['queued', 'running'].includes(task.status));
  const includedSentences = sentences.filter((sentence) => !sentence.excluded);
  const missing = includedSentences.filter((sentence) => !sentence.translation?.trim());
  const missingIds = missing
    .filter((sentence) => !sentence.pendingPersistence)
    .map((sentence) => sentence.id);

  return (
    <>
      <section className="review-translation-tools" aria-label={t('译文任务')}>
        <div>
          <strong>{t('句子译文')}</strong>
          <span>
            {data
              ? t('{0} / {1} 句', undefined, [
                  includedSentences.length - missing.length,
                  includedSentences.length,
                ])
              : t(error) || t('正在读取译文…')}
          </span>
        </div>
        {error ? <p role="alert">{t(error)}</p> : null}
        {onImport ? (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={active}
            onClick={onImport}
          >
            <FileInput size={14} aria-hidden="true" />
            {t(' 导入译文…')}
          </button>
        ) : null}
        {data?.model.configured ? (
          <button
            type="button"
            className="button button--outline button--small"
            disabled={starting || active || !missingIds.length}
            onClick={() => onGenerateMissing(missingIds)}
          >
            {starting ? <LoaderCircle className="spin" size={14} /> : null}
            {t('补全缺失译文')}
          </button>
        ) : (
          <Link className="text-link" to="/settings#models">
            {t('配置文字模型')}
          </Link>
        )}
        {active ? (
          <p className="review-task-message" role="status">
            {task?.stage || t('翻译任务进行中')}
            <button type="button" className="button button--quiet button--small" onClick={onCancel}>
              {t('取消')}
            </button>
          </p>
        ) : null}
      </section>
      {task?.status === 'succeeded' ? (
        <p className="notice notice--success" role="status">
          {t('翻译已完成，译文已更新。')}
        </p>
      ) : null}
      {task?.status === 'failed' ? (
        <p className="notice notice--warning" role="alert">
          {t('翻译失败：')}
          {(task.error == null ? task.error : t(task.error)) || t('请检查文字模型配置后重试。')}
        </p>
      ) : null}
      {task?.status === 'cancelled' ? (
        <p className="notice notice--neutral" role="status">
          {t('翻译任务已取消，已生成的译文仍保留。')}
        </p>
      ) : null}
    </>
  );
}
