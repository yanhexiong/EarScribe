import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useCopy } from '../../i18n/context';
import './recognition-dialog-shell.css';

export function RecognitionDialogShell({
  title,
  onClose,
  children,
  footer,
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  className?: string;
}) {
  const t = useCopy();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={className ? 'recognition-dialog ' + className : 'recognition-dialog'}
      aria-label={title}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="recognition-dialog__header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label={t('关闭')} onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      <div className="recognition-dialog__body">{children}</div>
      <footer className="recognition-dialog__footer">{footer}</footer>
    </dialog>
  );
}
