import type { DerivedRebuildProgress } from '@listening/contracts';
import { AlertCircle, LoaderCircle, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useCopy } from '../i18n/context';

export function LoadingState({ label = '正在加载' }: { label?: string }) {
  const t = useCopy();
  return (
    <div className="state-panel">
      <LoaderCircle className="spin" size={20} />
      <span>{t(label)}</span>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  const t = useCopy();
  return (
    <div className="empty-state">
      {Icon ? (
        <span className="empty-state__icon" aria-hidden="true">
          <Icon size={24} />
        </span>
      ) : null}
      <strong>{t(title)}</strong>
      {description ? <p>{t(description)}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  action,
}: {
  message: string;
  onRetry?: () => void;
  action?: React.ReactNode;
}) {
  const t = useCopy();
  return (
    <div className="notice notice--error" role="alert">
      <AlertCircle size={18} />
      <span>{t(message)}</span>
      {action}
      {onRetry ? (
        <button
          className="icon-button icon-button--small"
          onClick={onRetry}
          data-tooltip={t('重试')}
          aria-label={t('重试')}
        >
          <RefreshCw size={16} />
        </button>
      ) : null}
    </div>
  );
}

export function DerivedRebuildNotice({
  progress,
  message,
}: {
  progress?: DerivedRebuildProgress;
  message: string;
}) {
  const t = useCopy();
  const content = progress
    ? t('正在整理历史记录（{0}%）', 'Rebuilding study history ({0}%)', [progress.progressPercent])
    : t(message);
  return (
    <p className="notice notice--neutral" role="status" aria-live="polite">
      <LoaderCircle className="spin" size={16} />
      {content}
      <Link to="/jobs">{t('查看处理任务')}</Link>
    </p>
  );
}

export function InlineSpinner() {
  const t = useCopy();
  return <LoaderCircle className="spin" size={16} aria-label={t('处理中')} />;
}
