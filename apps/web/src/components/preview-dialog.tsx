import { useCopy } from '../i18n/context';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import './preview-dialog.css';

export function PreviewDialog({
  title,
  onClose,
  children,
  actions,
  busy = false,
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
  busy?: boolean;
  className?: string;
}) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      document.body.style.overflow = overflow;
      previous?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={'preview-dialog' + (className ? ' ' + className : '')}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="preview-dialog__header">
        <h2>{title}</h2>
        <button
          type="button"
          className="button button--quiet button--small"
          aria-label={t('关闭预览')}
          disabled={busy}
          onClick={onClose}
        >
          <X size={18} />
          {t('关闭')}
        </button>
      </header>
      <div className="preview-dialog__body">{children}</div>
      {actions ? <footer className="preview-dialog__actions">{actions}</footer> : null}
    </dialog>
  );
}
