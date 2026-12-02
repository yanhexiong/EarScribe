import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { LoaderCircle, ScanSearch } from 'lucide-react';
import type { SubtitleOcrEngineKind, SubtitleOcrPreviewFrame } from '@listening/contracts';
import { formatDuration } from '../../lib/format';
import { videoFrameUrl } from '../../api/proposed';

export function OcrSampleCheck({
  materialId,
  times,
  selectedIndex,
  frames,
  engine,
  apiAvailable,
  localAvailable,
  busy,
  checking,
  open,
  onToggle,
  onSelect,
  onCheck,
}: {
  materialId: string;
  times: number[];
  selectedIndex: number;
  frames: SubtitleOcrPreviewFrame[];
  engine: SubtitleOcrEngineKind;
  apiAvailable: boolean;
  localAvailable: boolean;
  busy: boolean;
  checking: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
  onSelect: (timeMs: number) => void;
  onCheck: () => void;
}) {
  const t = useCopy();
  return (
    <details
      className="transcript-ocr-dialog__samples"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <StudioSummary>{t('取样检查 · {0} 帧（可选）', undefined, [times.length])}</StudioSummary>
      {open ? (
        <>
          <div className="transcript-ocr-dialog__sample-list">
            {times.map((sampleTime, index) => {
              const frame = frames.find((entry) => entry.atMs === sampleTime);
              return (
                <button
                  type="button"
                  className={index === selectedIndex ? 'is-active' : ''}
                  key={sampleTime}
                  onClick={() => onSelect(sampleTime)}
                >
                  <img src={videoFrameUrl(materialId, sampleTime, 320)} alt="" />
                  <span>{formatDuration(sampleTime)}</span>
                  <small>
                    {frame?.lines
                      .filter((line) => line.kept)
                      .map((line) => line.text)
                      .join(' · ') || t('尚未识别')}
                  </small>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="button button--quiet button--small"
            disabled={checking || busy || (engine === 'api' ? !apiAvailable : !localAvailable)}
            onClick={onCheck}
          >
            {checking ? <LoaderCircle className="spin" size={14} /> : <ScanSearch size={14} />}
            {engine === 'api' ? t('明确发送6帧试识别') : t('检查6帧识别结果')}
          </button>
        </>
      ) : null}
    </details>
  );
}
