import { useCopy } from '../../i18n/context';
import { useEffect, useRef } from 'react';

export function ReviewCompletionDialog({
  open,
  pending,
  onContinue,
  onComplete,
}: {
  open: boolean;
  pending: number;
  onContinue: () => void;
  onComplete: () => void;
}) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="review-completion-dialog"
      aria-label={t('确认完成校对')}
      onClose={onContinue}
    >
      <h2>{t('仍有句子待确认')}</h2>
      <p>{t('还有 {0} 句未确认。仍要进入挖空吗？', undefined, [pending])}</p>
      <div className="review-completion-dialog__actions">
        <button className="button button--quiet" type="button" onClick={onContinue}>
          {t('继续校对')}
        </button>
        <button className="button button--primary" type="button" onClick={onComplete}>
          {t('仍要进入挖空')}
        </button>
      </div>
    </dialog>
  );
}
