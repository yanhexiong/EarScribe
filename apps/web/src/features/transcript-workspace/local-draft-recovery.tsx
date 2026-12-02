import { useLanguage } from '../../i18n/context';
import type { Locale } from '../../i18n/messages';
import { History } from 'lucide-react';
import './local-draft-recovery.css';

function formatSavedAt(savedAt: number, locale: Locale) {
  return new Date(savedAt).toLocaleString(locale, {
    month: locale === 'en' ? 'short' : 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Unsaved edits this browser kept for a revision that has changed since (another window, a
 * recognition task). Restoring writes them over that change, so it is the learner's call.
 */
export function LocalDraftRecoveryBar({
  savedAt,
  changed,
  onRestore,
  onDiscard,
}: {
  savedAt: number;
  changed: number;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  const { locale, t } = useLanguage();
  return (
    <div className="local-draft-recovery" role="alert">
      <History size={16} aria-hidden="true" />
      <p>
        <strong>
          {t('这台电脑上有 {0} 没来得及保存的改动', undefined, [formatSavedAt(savedAt, locale)])}
        </strong>
        {t('（{0} 句与现在不同）。之后文稿在别处改过，用本地改动会覆盖那次修改。', undefined, [
          changed,
        ])}
      </p>
      <div className="local-draft-recovery__actions">
        <button type="button" className="button button--outline button--small" onClick={onRestore}>
          {t('用本地改动')}
        </button>
        <button type="button" className="button button--quiet button--small" onClick={onDiscard}>
          {t('丢弃本地改动')}
        </button>
      </div>
    </div>
  );
}
