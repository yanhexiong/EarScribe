import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { LoaderCircle, RotateCcw } from 'lucide-react';
import type { TaskDetail, TaskSummary } from '@listening/contracts';
import { useMemo, useState } from 'react';
import { useTaskDetail } from '../../lib/use-task-detail';
import { parseOcrEvidence, shortModelSha, type EvidenceSection } from '../../lib/ocr-evidence';
import './ocr-result-details.css';

export function OcrResultDetails({ task }: { task: TaskSummary }) {
  const t = useCopy();
  const [expanded, setExpanded] = useState(false);
  const { state: detailState, retry } = useTaskDetail(task, { enabled: expanded });
  const detail = detailState.status === 'loaded' ? detailState.detail : null;
  const sections = useMemo(() => parseOcrEvidence(detail?.checkpoints), [detail?.checkpoints]);
  const output = detail ? readOcrOutput(detail) : null;
  const completed = task.status === 'succeeded' || task.status === 'needs_review';

  if (task.type !== 'subtitle_ocr' || !completed) return null;

  return (
    <details
      className="transcript-ocr-result-details"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <StudioSummary>{t('识别与清洗详情')}</StudioSummary>
      {detailState.status === 'loading' || detailState.status === 'idle' ? (
        <p className="transcript-ocr-result-details__loading" role="status">
          <LoaderCircle className="spin" size={14} />
          {t('正在读取任务详情…')}
        </p>
      ) : detailState.status === 'error' ? (
        <div className="transcript-ocr-result-details__error" role="alert">
          <span>{t(detailState.message)}</span>
          <button type="button" className="button button--quiet button--small" onClick={retry}>
            <RotateCcw size={14} />
            {t('重试')}
          </button>
        </div>
      ) : (
        <div className="transcript-ocr-result-details__body">
          {output ? <TimingNotes output={output} /> : null}
          {sections.length ? (
            <EvidenceSections sections={sections} />
          ) : (
            <p className="transcript-ocr-result-details__empty">
              {t('没有记录自动清洗或合并说明。')}
            </p>
          )}
        </div>
      )}
    </details>
  );
}

function TimingNotes({
  output,
}: {
  output: {
    timingReviewCount: number | null;
    listeningReviewCount: number | null;
    alignmentEngine: string | null;
    alignmentModelSha256: string | null;
  };
}) {
  const t = useCopy();
  const review = output.timingReviewCount;
  const focused = output.listeningReviewCount;
  const engine = output.alignmentEngine ? alignmentEngineLabel(output.alignmentEngine) : null;
  const model = shortModelSha(output.alignmentModelSha256);
  if (review === null && !engine) return null;

  return (
    <section className="transcript-ocr-result-details__timing" aria-label={t('音频定位说明')}>
      {review !== null ? (
        <p>
          {t('音频定位：{0} 句待试听确认', undefined, [review])}
          {focused ? t('，其中 {0} 句建议重点试听', undefined, [focused]) : ''}
        </p>
      ) : null}
      {engine ? (
        <p>
          {t('对齐引擎：{0}', undefined, [engine])}
          {model ? (
            <span data-tooltip={t('模型 SHA-256：{0}', undefined, [output.alignmentModelSha256])}>
              {t(' · 模型 {0}', undefined, [model])}
            </span>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

function EvidenceSections({ sections }: { sections: EvidenceSection[] }) {
  const t = useCopy();
  return (
    <div className="transcript-ocr-result-details__evidence">
      <p>{t('自动清洗与合并的依据；文稿仍需校对确认。')}</p>
      {sections.map((section) => (
        <section key={section.id} aria-label={section.title}>
          <h3>{t(section.title)}</h3>
          {section.groups.map((group) => (
            <div className="transcript-ocr-result-details__group" key={group.key}>
              <h4>
                {group.label} <span>{t('{0} 条', undefined, [group.count])}</span>
              </h4>
              {group.items.length ? (
                <ul>
                  {group.items.map((item, index) => (
                    <li key={`${item.time}-${index}`}>
                      <time>{item.time}</time>
                      <span>{item.text}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {group.more ? <p>{t('另有 {0} 条', undefined, [group.more])}</p> : null}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function readOcrOutput(detail: TaskDetail) {
  const output = detail.output;
  if (!output || typeof output !== 'object' || Array.isArray(output)) return null;
  const count = (key: string) => {
    const value = Reflect.get(output, key);
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const string = (key: string) => {
    const value = Reflect.get(output, key);
    return typeof value === 'string' && value ? value : null;
  };
  return {
    timingReviewCount: count('timingReviewCount'),
    listeningReviewCount: count('listeningReviewCount'),
    alignmentEngine: string('alignmentEngine'),
    alignmentModelSha256: string('alignmentModelSha256'),
  };
}

function alignmentEngineLabel(engine: string): string {
  if (engine.startsWith('wav2vec2-base')) return '本地英文对齐（CTC）';
  if (/dtw|echogarden/iu.test(engine)) return '备用对齐（DTW）';
  return engine;
}
