import { useLanguage } from '../../i18n/context';
import { Check, CircleAlert, Hand, LoaderCircle, PencilLine } from 'lucide-react';
import './review-autosave-status.css';

export type AutosaveStatus =
  | { state: 'idle' }
  | { state: 'pending' }
  | { state: 'saving' }
  | { state: 'saved'; at: number }
  /** Rejected or lost; retried on the next edit or automatically for a lost connection. */
  | { state: 'failed'; message: string }
  /** Someone else changed the revision; autosave stops until the page is reloaded. */
  | { state: 'paused'; message: string }
  /** This revision is saved by hand. */
  | { state: 'manual'; message: string };

/** One line that says whether the transcript is safe, worded so it never relies on colour. */
export function ReviewAutosaveStatus({ status }: { status: AutosaveStatus }) {
  const { locale, t } = useLanguage();
  if (status.state === 'idle') return null;
  const problem = status.state === 'failed' || status.state === 'paused';
  return (
    <span
      className={'review-autosave' + (problem ? ' is-problem' : '')}
      role={problem ? 'alert' : 'status'}
      data-state={status.state}
      data-tooltip={'message' in status ? t(status.message) : undefined}
    >
      {status.state === 'pending' ? (
        <>
          <PencilLine size={14} aria-hidden="true" />
          {t(' 有改动，稍后自动保存')}
        </>
      ) : status.state === 'saving' ? (
        <>
          <LoaderCircle size={14} className="spin" aria-hidden="true" />
          {t(' 正在自动保存…')}
        </>
      ) : status.state === 'saved' ? (
        <>
          <Check size={14} aria-hidden="true" />
          {t(' 已自动保存 {0}', undefined, [
            new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(
              status.at,
            ),
          ])}
        </>
      ) : status.state === 'manual' ? (
        <>
          <Hand size={14} aria-hidden="true" /> {t(status.message)}
        </>
      ) : (
        <>
          <CircleAlert size={14} aria-hidden="true" />
          {status.state === 'failed' ? t('自动保存失败：') : t('自动保存已暂停：')}
          {t(status.message)}
        </>
      )}
    </span>
  );
}
