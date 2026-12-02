import { useCopy } from '../../i18n/context';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import './review-processing-drawer.css';

export function ReviewProcessingDrawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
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
      className="review-processing-drawer"
      aria-label={t('处理设置')}
      onClose={onClose}
    >
      <header className="review-processing-drawer__heading">
        <h2>{t('处理设置')}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t('关闭处理设置')}
          data-tooltip={t('关闭处理设置')}
          onClick={() => dialog.current?.close()}
        >
          <X size={17} />
        </button>
      </header>
      <div className="review-processing-drawer__body">{children}</div>
    </dialog>
  );
}
