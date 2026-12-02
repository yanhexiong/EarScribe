import { useCopy } from '../../i18n/context';
import type { PointerEventHandler, RefObject } from 'react';
import { formatDuration } from '../../lib/format';
import { subtitleRegionHandles } from '../../lib/subtitle-region';
import { videoFrameUrl, type SubtitleRegion } from '../../api/proposed';

export function OcrFrameStage({
  materialId,
  atMs,
  startMs,
  endMs,
  width,
  height,
  region,
  frameError,
  dragAction,
  timeDisabled,
  stageRef,
  onTimeChange,
  onFrameError,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onNudgeRegion,
}: {
  materialId: string;
  atMs: number;
  startMs: number;
  endMs: number;
  width: number;
  height: number;
  region: SubtitleRegion;
  frameError: boolean;
  dragAction: string | null;
  timeDisabled: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  onTimeChange: (timeMs: number) => void;
  onFrameError: () => void;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
  onPointerMove: PointerEventHandler<HTMLDivElement>;
  onPointerUp: PointerEventHandler<HTMLDivElement>;
  onPointerCancel: PointerEventHandler<HTMLDivElement>;
  onNudgeRegion: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const t = useCopy();
  return (
    <div className="transcript-ocr-dialog__stage-wrap">
      <div
        ref={stageRef}
        className="transcript-ocr-dialog__stage"
        style={{ aspectRatio: `${width} / ${height}` }}
        data-drag-action={dragAction ?? undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        {frameError ? (
          <span className="transcript-ocr-dialog__frame-error" role="status">
            {t('这一帧读取失败，请换一个时间点。')}
          </span>
        ) : (
          <img
            src={videoFrameUrl(materialId, atMs, 960)}
            alt={t('视频帧 {0}', undefined, [formatDuration(atMs)])}
            draggable={false}
            onError={onFrameError}
          />
        )}
        <div
          className="transcript-ocr-dialog__region"
          data-testid="ocr-region"
          style={{
            left: `${region.left * 100}%`,
            top: `${region.top * 100}%`,
            width: `${(region.right - region.left) * 100}%`,
            height: `${(region.bottom - region.top) * 100}%`,
          }}
        >
          <button
            type="button"
            className="transcript-ocr-dialog__region-move"
            data-region-action="move"
            aria-label={t('移动字幕选区')}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            onKeyDown={onNudgeRegion}
          />
          {subtitleRegionHandles.map(([direction, title]) => (
            <button
              key={direction}
              type="button"
              className={`transcript-ocr-dialog__handle transcript-ocr-dialog__handle--${direction}`}
              data-region-action={direction}
              aria-label={t('调整选区{0}', undefined, [t(title)])}
              data-tooltip={t('调整{0}', undefined, [t(title)])}
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
              onKeyDown={onNudgeRegion}
            />
          ))}
        </div>
      </div>
      <div className="transcript-ocr-dialog__timebar">
        <input
          type="range"
          min={startMs}
          max={endMs}
          step={100}
          value={atMs}
          disabled={timeDisabled}
          onChange={(event) => onTimeChange(Number(event.target.value))}
          aria-label={t('试识别画面时间')}
        />
        <time>{formatDuration(atMs)}</time>
      </div>
    </div>
  );
}
