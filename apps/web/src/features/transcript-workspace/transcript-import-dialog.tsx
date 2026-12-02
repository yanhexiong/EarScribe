import { useCopy } from '../../i18n/context';
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { TranscriptAttachment } from '../../components/transcript-attachment';
import './review-workspace.css';

export function TranscriptImportDialog({
  open,
  materialId,
  revisionId,
  canTime = false,
  onClose,
}: {
  open: boolean;
  materialId: string;
  revisionId: string | null;
  /** The material has audio, so the import can go straight to manual timing. */
  canTime?: boolean;
  onClose: () => void;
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
      className="review-import-dialog"
      aria-label={t('导入原文或字幕')}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div className="review-recognition-dialog__header">
        <h2>{t('导入原文或字幕')}</h2>
        <button type="button" className="icon-button" aria-label={t('关闭')} onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      <div className="review-import-dialog__body">
        <TranscriptAttachment
          materialId={materialId}
          revisionId={revisionId}
          canTime={canTime}
          onImported={onClose}
        />
      </div>
    </dialog>
  );
}
