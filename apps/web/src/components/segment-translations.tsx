import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { Check, Languages, LoaderCircle, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Segment } from '@listening/contracts';
import { useTask } from '../features/transcript-workspace/use-task';
import {
  BackendPendingError,
  translationApi,
  type GenerateTranslationsInput,
  type RevisionTranslations,
  type SegmentTranslation,
  type TranslationSource,
} from '../api/proposed';
import './segment-translations.css';

const sourceLabels: Record<TranslationSource, string> = {
  subtitle: '字幕',
  model: 'AI',
  user: '手动',
};
const finished = new Set(['succeeded', 'failed', 'needs_review', 'cancelled']);
type RowState = { state: 'saving' | 'saved' | 'error'; message?: string };

/** Sentence-by-sentence Chinese translations of one revision; used by handout export. */
export function SegmentTranslations({
  revisionId,
  segments,
}: {
  revisionId: string;
  segments: Segment[];
}) {
  const t = useCopy();
  const studySegments = segments.filter(
    (segment) => !segment.excludedFromExercises && !segment.metadata,
  );
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<RevisionTranslations | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const { task, error: taskError } = useTask(taskId);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await translationApi.list(revisionId);
      setData(next);
      setDrafts(Object.fromEntries(next.items.map((item) => [item.segmentId, item.text])));
      setError('');
    } catch (reason) {
      if (reason instanceof BackendPendingError) setPending(true);
      else setError(reason instanceof Error ? reason.message : '译文读取失败');
    }
  }, [revisionId]);

  useEffect(() => {
    if (open && !data && !pending) void load();
  }, [open, data, pending, load]);

  useEffect(() => {
    if (task?.status === 'succeeded') void load();
  }, [task?.id, task?.status, load]);
  useEffect(() => {
    if (taskError) setError(taskError);
  }, [taskError]);

  const byId = new Map(data?.items.map((item) => [item.segmentId, item]));
  const translated = studySegments.filter((segment) => byId.get(segment.id)?.text.trim()).length;
  const missing = studySegments.length - translated;
  const modelCount = data?.items.filter((item) => item.source === 'model').length ?? 0;
  const running = Boolean(task && !finished.has(task.status));
  const visible = onlyMissing
    ? studySegments.filter((segment) => !byId.get(segment.id)?.text.trim())
    : studySegments;

  async function save(segment: Segment) {
    const current = byId.get(segment.id);
    const text = (drafts[segment.id] ?? '').trim();
    if (text === (current?.text ?? '')) return;
    setRows((value) => ({ ...value, [segment.id]: { state: 'saving' } }));
    try {
      const result = await translationApi.save(
        revisionId,
        segment.id,
        text,
        current?.version ?? null,
      );
      setData((value) => {
        if (!value) return value;
        const items = value.items.filter((item) => item.segmentId !== segment.id);
        if ('segmentId' in result) items.push(result as SegmentTranslation);
        return { ...value, items };
      });
      setRows((value) => ({ ...value, [segment.id]: { state: 'saved' } }));
    } catch (reason) {
      setRows((value) => ({
        ...value,
        [segment.id]: {
          state: 'error',
          message: reason instanceof Error ? reason.message : '保存失败',
        },
      }));
    }
  }

  async function generate(scope: GenerateTranslationsInput['scope']) {
    setStarting(true);
    setError('');
    try {
      const started = await translationApi.generate(revisionId, { scope });
      setTaskId(started.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '翻译任务创建失败');
    } finally {
      setStarting(false);
    }
  }

  const output = task?.status === 'succeeded' ? task.outputSummary?.fields : undefined;

  return (
    <details
      className="segment-translations"
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <StudioSummary>
        <Languages size={15} aria-hidden="true" />
        {t('中文翻译')}
        {data ? (
          <span>{t('{0} / {1} 句', undefined, [translated, studySegments.length])}</span>
        ) : null}
      </StudioSummary>
      <div className="segment-translations__body">
        <p className="segment-translations__intro">
          {t(
            '译文按句保存在当前原文版本上，用于导出讲义的答案对照；不会出现在在线听写里，修改译文不会产生新版本。',
          )}
        </p>
        {pending ? (
          <p className="segment-translations__pending">
            {t('后端尚未提供句子翻译（FE-03），界面已就绪，暂不能保存。')}
          </p>
        ) : null}
        {error ? <p className="inline-error">{t(error)}</p> : null}
        <div className="segment-translations__toolbar">
          <label>
            <input
              type="checkbox"
              checked={onlyMissing}
              onChange={(event) => setOnlyMissing(event.target.checked)}
            />
            {t('只看缺少译文的句子')}
            {data ? t('（{0}）', ' ({0})', [missing]) : ''}
          </label>
          <span className="segment-translations__model">
            {t('文字模型：')}
            {data?.model.configured
              ? data.model.name || t('已配置')
              : pending
                ? '—'
                : t('尚未配置')}
            {data ? (
              <Link className="text-link" to="/settings#models">
                {data.model.configured ? t('更换模型') : t('去配置')}
              </Link>
            ) : null}
          </span>
          <button
            type="button"
            className="button button--outline button--small"
            disabled={!data?.model.configured || !missing || running || starting}
            onClick={() => void generate('missing')}
          >
            {running || starting ? (
              <LoaderCircle className="spin" size={14} />
            ) : (
              <WandSparkles size={14} />
            )}
            {t('AI 补全缺少的译文')}
          </button>
          {modelCount ? (
            <button
              type="button"
              className="button button--quiet button--small"
              disabled={!data?.model.configured || running || starting}
              onClick={() => void generate('model')}
            >
              {t('重新生成 AI 译文（{0}）', undefined, [modelCount])}
            </button>
          ) : null}
        </div>
        {task ? (
          <p className="segment-translations__task" role="status">
            {running
              ? t('正在翻译… {0}', undefined, [task.stage])
              : output
                ? t('已翻译 {0} 句{1}。', undefined, [
                    typeof output?.translatedCount === 'number' ? output.translatedCount : 0,
                    typeof output?.skippedCount === 'number' && output.skippedCount
                      ? '，跳过 ' + output.skippedCount + ' 句'
                      : '',
                  ])
                : t('翻译未完成：{0}', undefined, [task.error || task.stage])}
          </p>
        ) : null}
        <ol className="segment-translations__list">
          {visible.map((segment) => {
            const item = byId.get(segment.id);
            const row = rows[segment.id];
            return (
              <li key={segment.id}>
                <span className="segment-translations__index">
                  {studySegments.indexOf(segment) + 1}
                </span>
                <p lang="en">{segment.text}</p>
                <div className="segment-translations__field">
                  <textarea
                    rows={2}
                    lang="zh-CN"
                    value={drafts[segment.id] ?? ''}
                    placeholder={pending ? '' : t('填写中文翻译')}
                    disabled={!data || running}
                    aria-label={t('第 {0} 句中文翻译', undefined, [
                      studySegments.indexOf(segment) + 1,
                    ])}
                    onChange={(event) =>
                      setDrafts((value) => ({ ...value, [segment.id]: event.target.value }))
                    }
                    onBlur={() => void save(segment)}
                  />
                  <small>
                    {item ? (
                      <span className={'segment-translations__source is-' + item.source}>
                        {t(sourceLabels[item.source])}
                      </span>
                    ) : null}
                    {row?.state === 'saving' ? t('保存中…') : null}
                    {row?.state === 'saved' ? (
                      <>
                        <Check size={12} />
                        {t(' 已保存')}
                      </>
                    ) : null}
                    {row?.state === 'error' ? (
                      <span className="inline-error">{t(row.message ?? '保存失败')}</span>
                    ) : null}
                  </small>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}
