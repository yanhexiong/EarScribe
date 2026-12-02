import { useCopy } from '../../i18n/context';
import { useEffect, useState, type ComponentProps } from 'react';
import { AudioAlignmentEditor } from '../../components/audio-alignment-editor';
import { videoFrameUrl } from '../../api/proposed';
import { formatDuration } from '../../lib/format';
import { timelineFrameTimes } from './review-timeline-logic';
import './review-timeline.css';

const COMPACT_REVIEW_QUERY = '(min-width: 1100px) and (min-height: 600px)';

function useCompactReviewViewport() {
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(COMPACT_REVIEW_QUERY).matches,
  );

  useEffect(() => {
    const query = window.matchMedia(COMPACT_REVIEW_QUERY);
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return compact;
}

export function ReviewTimeline({
  materialId,
  showVideoFrames,
  durationMs,
  editorProps,
  onSeek,
}: {
  materialId: string;
  showVideoFrames: boolean;
  durationMs: number | null;
  editorProps: ComponentProps<typeof AudioAlignmentEditor>;
  onSeek: (atMs: number) => void;
}) {
  const t = useCopy();
  const compactViewport = useCompactReviewViewport();
  const [window, setWindow] = useState({ startMs: 0, endMs: 30_000 });
  const [picturesOpen, setPicturesOpen] = useState(false);
  const times = showVideoFrames ? timelineFrameTimes(window, durationMs) : [];
  const picturesShown = picturesOpen && times.length > 0;
  return (
    <section className="review-timeline" aria-label={t('文稿底部时间轴')}>
      <AudioAlignmentEditor
        {...editorProps}
        headingAccessory={
          // The toggle sits in the heading row: the video becomes ready after the timeline, and
          // a row of its own appearing then would shrink the video.
          times.length ? (
            <button
              type="button"
              className="review-timeline__pictures-toggle"
              aria-expanded={picturesShown}
              aria-controls="review-timeline-pictures"
              onClick={() => setPicturesOpen((open) => !open)}
            >
              {picturesShown
                ? t('收起取样画面')
                : t('取样画面 · {0} 张', undefined, [times.length])}
            </button>
          ) : null
        }
        waveformHeight={compactViewport ? 42 : 100}
        timelineHeight={compactViewport ? 16 : 22}
        onVisibleRangeChange={(range) => {
          setWindow(range);
          editorProps.onVisibleRangeChange?.(range);
        }}
      />
      {picturesShown ? (
        <div
          className="review-timeline__pictures"
          id="review-timeline-pictures"
          role="group"
          aria-label={t('时间轴取样画面')}
        >
          <div className="review-timeline__frames">
            {times.map((atMs) => (
              <button
                className="button button--quiet button--small"
                type="button"
                key={atMs}
                onClick={() => onSeek(atMs)}
                aria-label={t('{0} 取样画面，点击移动播放头', undefined, [formatDuration(atMs)])}
              >
                <img
                  src={videoFrameUrl(materialId, atMs, 240)}
                  alt={t('{0} 的视频取样画面', undefined, [formatDuration(atMs)])}
                  loading="lazy"
                />
                <time>{formatDuration(atMs)}</time>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
