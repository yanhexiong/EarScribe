import { useCopy } from '../../i18n/context';
import { LoaderCircle, RotateCcw, X } from 'lucide-react';
export function AcquisitionStatus({
  imageText,
  detectionStatus,
  onCancelDetection,
  onRetryDetection,
}: {
  imageText: string;
  detectionStatus: 'idle' | 'checking' | 'done' | 'failed' | 'cancelled';
  onCancelDetection: () => void;
  onRetryDetection: () => void;
}) {
  const t = useCopy();
  if (!imageText) return null;

  return (
    <div className="transcript-acquisition__status">
      <p className="transcript-acquisition__image-status" role="status">
        {detectionStatus === 'checking' ? (
          <>
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            {imageText}
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={onCancelDetection}
            >
              <X size={14} />
              {t('取消')}
            </button>
          </>
        ) : (
          imageText
        )}
        {['failed', 'cancelled'].includes(detectionStatus) ? (
          <button type="button" className="text-link" onClick={onRetryDetection}>
            <RotateCcw size={14} />
            {t('重试')}
          </button>
        ) : null}
      </p>
    </div>
  );
}
