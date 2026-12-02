import { StudioSummary } from '../../components/studio-summary';
import { useCopy, useLanguage } from '../../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { TaskSummary, TranslationAcquisitionOptions } from '@listening/contracts';
import { acquiredTranslationSummary, readAcquiredTranslation } from './translation-origin';
import {
  TranslationSourcePicker,
  useTranslationCapabilities,
  type TranslationSourceChoice,
} from './translation-source-picker';
import './acquisition-translation.css';

const SOURCE_NAMES = { subtitle_file: '字幕文件', caption_track: '平台字幕', ocr: '画面字幕' };

/**
 * The translation half of getting a transcript: keep what the current revision has, and
 * optionally pull Chinese subtitles from a different place than the English source.
 * Reports null while a picked source is incomplete, so the dialog can hold its start button.
 */
export function AcquisitionTranslation({
  name,
  materialId,
  hasRevision,
  exclude,
  sourceNote,
  onChange,
}: {
  name: string;
  materialId: string;
  /** A transcript exists already, so there are translations to keep or drop. */
  hasRevision: boolean;
  exclude?: Array<'caption_track' | 'ocr'>;
  /** Shown once a separate source is picked, e.g. what happens to the task's own Chinese. */
  sourceNote?: string;
  onChange: (value: TranslationAcquisitionOptions | null) => void;
}) {
  const t = useCopy();
  const capabilities = useTranslationCapabilities(materialId);
  const [choice, setChoice] = useState<TranslationSourceChoice>({ kind: 'none' });
  const [keep, setKeep] = useState(true);
  const [replaceInherited, setReplaceInherited] = useState(false);
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });

  const inherits = hasRevision && keep;
  useEffect(() => {
    if (choice.kind === 'incomplete') {
      report.current(null);
      return;
    }
    report.current({
      ...(hasRevision ? { keepTranslations: keep } : {}),
      ...(choice.kind === 'source'
        ? {
            translation: {
              source: choice.source,
              overwrite: inherits && replaceInherited ? 'replace_subtitle_and_model' : 'empty_only',
            },
          }
        : {}),
    });
  }, [choice, hasRevision, keep, inherits, replaceInherited]);

  const summary = [
    hasRevision ? t(keep ? '保留现有译文' : '不保留现有译文') : '',
    choice.kind === 'none'
      ? t('不另外导入')
      : choice.kind === 'incomplete'
        ? t('另导入：还没选好')
        : t('另导入：') + t(SOURCE_NAMES[choice.source.kind]),
  ].filter(Boolean);

  return (
    <details className="acquisition-translation">
      <StudioSummary>
        {t('译文 ')}
        <span>{summary.join(' · ')}</span>
      </StudioSummary>
      <div className="acquisition-translation__body">
        {hasRevision ? (
          <label className="acquisition-translation__check">
            <input
              type="checkbox"
              checked={keep}
              onChange={(event) => setKeep(event.target.checked)}
            />
            <span>
              {t('保留现有译文')}
              <small>
                {t(
                  '字幕和手动译文按时间移到新句子；AI 译文只在原文一字不差时保留。旧版本不会被改动。',
                )}
              </small>
            </span>
          </label>
        ) : null}
        <TranslationSourcePicker
          name={name}
          capabilities={capabilities}
          allowNone
          noneHint={
            hasRevision && keep
              ? '只用带过来的译文；之后也可以在校对页「导入译文」'
              : '之后可以在校对页「导入译文」或用 AI 补全'
          }
          exclude={exclude}
          onChange={setChoice}
        />
        {choice.kind !== 'none' && inherits ? (
          <label className="acquisition-translation__check">
            <input
              type="checkbox"
              checked={replaceInherited}
              onChange={(event) => setReplaceInherited(event.target.checked)}
            />
            <span>
              {t('新来源覆盖带过来的字幕和 AI 译文')}
              <small>{t('不勾选时只填空着的句子。手动译文始终保留。')}</small>
            </span>
          </label>
        ) : null}
        {choice.kind !== 'none' && sourceNote ? <small>{t(sourceNote)}</small> : null}
        {choice.kind === 'incomplete' ? (
          <p className="acquisition-translation__pending" role="status">
            {t('选好字幕文件或字幕轨后才能开始；不需要就选「不另外导入」。')}
          </p>
        ) : null}
      </div>
    </details>
  );
}

/** What a transcript task did with translations: carried over, imported, or failed to import. */
export function AcquiredTranslationDetails({ task }: { task: TaskSummary }) {
  const { locale, t } = useLanguage();
  const completed = task.status === 'succeeded' || task.status === 'needs_review';
  if (!completed) return null;
  const acquired = readAcquiredTranslation(task.outputSummary?.fields);
  if (!acquired) return null;
  const lines = acquiredTranslationSummary(acquired, locale);
  const error = acquired.error ? t(acquired.error) : null;
  if (!lines.length && !error) return null;
  return (
    <section className="acquired-translation" aria-label={t('译文结果')}>
      {lines.length ? (
        <ul>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="acquired-translation__error">
          <TriangleAlert size={15} aria-hidden="true" />
          <strong>{t('译文没有导入：')}</strong>
          {locale === 'en' ? ' ' : ''}
          {error + (/[。！？.!?]$/u.test(error) ? '' : t('。', '.'))}
          {locale === 'en' ? ' ' : ''}
          {t('原文已经保存。打开新版本后，可以在「导入译文」里重试，不用重新识别。')}
        </p>
      ) : null}
    </section>
  );
}
