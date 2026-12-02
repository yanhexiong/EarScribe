import { SubtitleExportButton } from '../../components/subtitle-export';
import { useCopy } from '../../i18n/context';
import { Check, Keyboard, Save, Settings2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { ReviewAutosaveStatus, type AutosaveStatus } from './review-autosave-status';
import { ReviewVersionMenu } from './review-version-menu';
import type { ReviewSentenceCounts } from './review-logic';

export function ReviewWorkspaceToolbar({
  counts,
  materialId,
  revisionId,
  revisionNumber,
  dirty,
  autosaveStatus,
  timing = false,
  canTime = false,
  onToggleTiming,
  busy,
  disabled,
  canComplete,
  onSaveAndSwitchRevision,
  onDiscardAndSwitchRevision,
  onOpenProcessing,
  onSaveDraft,
  onComplete,
  children,
}: {
  counts: ReviewSentenceCounts;
  materialId: string;
  revisionId: string | null;
  revisionNumber: number;
  dirty: boolean;
  autosaveStatus: AutosaveStatus;
  timing?: boolean;
  /** Manual timing needs the audio. */
  canTime?: boolean;
  onToggleTiming?: () => void;
  busy: boolean;
  disabled: boolean;
  canComplete: boolean;
  onSaveAndSwitchRevision: (revisionId: string) => Promise<boolean>;
  onDiscardAndSwitchRevision: (revisionId: string) => void;
  onOpenProcessing: () => void;
  onSaveDraft: () => void;
  onComplete: () => void;
  children?: ReactNode;
}) {
  const t = useCopy();
  const blocked = busy || disabled;
  return (
    <div className="transcript-review-workspace__toolbar">
      <div className="transcript-review-workspace__status-group">
        <span className="transcript-review-workspace__counts">
          <strong>{t('已确认 {0} / {1} 句', undefined, [counts.confirmed, counts.all])}</strong>
          {counts.pending ? t(' · 待处理 {0}', undefined, [counts.pending]) : ''}
          {counts.lowConfidence ? t(' · 低置信 {0}', undefined, [counts.lowConfidence]) : ''}
          {counts.problems ? t(' · 有问题 {0}', undefined, [counts.problems]) : ''}
        </span>
        <ReviewAutosaveStatus status={autosaveStatus} />
        {children}
      </div>
      <div className="transcript-review-workspace__top-actions">
        {revisionId ? (
          <ReviewVersionMenu
            materialId={materialId}
            revisionId={revisionId}
            revisionNumber={revisionNumber}
            dirty={dirty}
            onSaveAndSwitchRevision={onSaveAndSwitchRevision}
            onDiscardAndSwitchRevision={onDiscardAndSwitchRevision}
          />
        ) : null}
        {revisionId ? (
          <SubtitleExportButton revisionId={revisionId} iconOnly disabled={blocked} />
        ) : null}
        {canTime ? (
          <button
            className={'button button--small ' + (timing ? 'button--primary' : 'button--outline')}
            type="button"
            aria-pressed={timing}
            disabled={blocked && !timing}
            data-tooltip={t('像字幕软件一样边听边按键，给每句打开始和结束时间')}
            onClick={onToggleTiming}
          >
            <Keyboard size={15} aria-hidden="true" />
            {t(' 手动打轴')}
          </button>
        ) : null}
        <button
          className="button button--quiet button--small"
          type="button"
          onClick={onOpenProcessing}
        >
          <Settings2 size={15} />
          {t(' 处理设置')}
        </button>
        <button
          className="button button--outline button--small"
          type="button"
          disabled={blocked}
          onClick={onSaveDraft}
        >
          <Save size={15} />
          {t(' 保存原文草稿')}
        </button>
        <button
          className={
            'button button--small ' + (counts.pending === 0 ? 'button--primary' : 'button--outline')
          }
          type="button"
          aria-label={t('完成校对，进入挖空')}
          disabled={!canComplete || blocked}
          onClick={onComplete}
        >
          <Check size={15} />
          {t(' 完成校对 ')}
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}
