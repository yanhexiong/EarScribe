import { StudioSelect, StudioOption } from '../../components/studio-select';
import { useCopy } from '../../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { Check, LoaderCircle, X } from 'lucide-react';
import type { SubtitleOcrPreview } from '@listening/contracts';
import { subtitleOcrApi } from '../../api/proposed';
import { TranscriptRecognition } from '../../components/transcript-recognition';
import type { ReviewSentence } from './review-logic';
import { InlineTextDiff } from '../../components/inline-text-diff';
import './review-dialog.css';

type RegionPreset = 'bottom-double' | 'bottom-single' | 'full';

export function ReviewRecognitionDialog({
  open,
  materialId,
  revisionId,
  sentence,
  segmentIds,
  durationMs,
  videoDurationMs,
  speechModel,
  speechConfigured,
  onBusyChange,
  onClose,
  onApply,
}: {
  open: boolean;
  materialId: string;
  revisionId: string | null;
  sentence: ReviewSentence | null;
  segmentIds: string[];
  durationMs: number | null;
  videoDurationMs?: number | null;
  speechModel: string;
  speechConfigured: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onApply: (text: string) => void;
}) {
  const t = useCopy();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const busyChangeRef = useRef(onBusyChange);
  const [preview, setPreview] = useState<SubtitleOcrPreview | null>(null);
  const [candidateText, setCandidateText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [regionPreset, setRegionPreset] = useState<RegionPreset>('bottom-double');

  const currentFingerprint = JSON.stringify([
    revisionId,
    sentence?.id,
    sentence?.text,
    sentence?.startMs,
    sentence?.endMs,
    videoDurationMs,
    regionPreset,
  ]);
  const requestFingerprint = useRef(currentFingerprint);

  useEffect(() => {
    busyChangeRef.current = onBusyChange;
  }, [onBusyChange]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    return () => {
      request.current?.abort();
      busyChangeRef.current(false);
    };
  }, []);

  useEffect(() => {
    request.current?.abort();
    requestFingerprint.current = currentFingerprint;
    setPreview(null);
    setCandidateText('');
    setError('');
    setBusy(false);
    busyChangeRef.current(false);
  }, [open, currentFingerprint]);

  function close() {
    request.current?.abort();
    setBusy(false);
    onBusyChange(false);
    onClose();
  }

  function changeRegionPreset(value: string) {
    if (!isRegionPreset(value) || value === regionPreset) return;
    request.current?.abort();
    request.current = null;
    setBusy(false);
    busyChangeRef.current(false);
    setPreview(null);
    setCandidateText('');
    setError('');
    setRegionPreset(value);
  }

  async function runOcr() {
    if (!sentence || sentence.startMs == null || sentence.endMs == null || !revisionId) {
      setError('请先为本句设置有效的开始和结束时间。');
      return;
    }
    const endMs = Math.min(sentence.endMs, videoDurationMs ?? sentence.endMs);
    if (endMs <= sentence.startMs) {
      setError('本句时间超出视频画面范围，请调整时间或使用语音转写。');
      return;
    }
    const duration = Math.max(1, endMs - sentence.startMs);
    const timestampsMs = Array.from(
      new Set([
        sentence.startMs,
        Math.floor(sentence.startMs + duration / 2),
        Math.max(sentence.startMs, endMs - 1),
      ]),
    );
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    requestFingerprint.current = currentFingerprint;
    setBusy(true);
    onBusyChange(true);
    setError('');
    setPreview(null);
    setCandidateText('');
    try {
      const result = await subtitleOcrApi.preview(
        materialId,
        {
          engine: 'local_bilingual',
          region:
            regionPreset === 'full'
              ? { top: 0, bottom: 1, left: 0, right: 1 }
              : regionPreset === 'bottom-single'
                ? { top: 0.84, bottom: 1, left: 0, right: 1 }
                : { top: 0.72, bottom: 1, left: 0, right: 1 },
          lineFilter: 'all',
          timestampsMs,
        },
        controller.signal,
      );
      if (controller.signal.aborted || requestFingerprint.current !== currentFingerprint) return;
      setPreview(result);
      const votes = result.frames
        .map((frame) =>
          frame.lines
            .filter((line) => line.kept && line.language === 'en')
            .map((line) => line.text.trim())
            .filter(Boolean)
            .join(' ')
            .trim(),
        )
        .filter(Boolean);
      const frequency = new Map<string, number>();
      votes.forEach((text) => frequency.set(text, (frequency.get(text) ?? 0) + 1));
      const candidate = [...frequency.entries()].sort(
        ([aText, aCount], [bText, bCount]) => bCount - aCount || bText.length - aText.length,
      )[0]?.[0];
      if (!candidate) setError('这几帧没有读到英文字幕，可调整画面区域或继续保留当前文字。');
      else setCandidateText(candidate);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : '本地字幕识别失败，请调整时间后重试。');
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="review-recognition-dialog"
      aria-label={t('重新识别此句')}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <header className="review-recognition-dialog__header">
        <div>
          <h2>{t('重新识别此句')}</h2>
        </div>
        <button className="icon-button" type="button" aria-label={t('关闭')} onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="review-recognition-dialog__body">
        <section className="review-candidate" aria-label={t('当前文本')}>
          <h3>{t('当前文本')}</h3>
          <p lang="en">{sentence?.text || t('（空）')}</p>
        </section>
        <section className="review-candidate" aria-label={t('画面字幕识别结果')}>
          <div className="review-candidate__heading">
            <h3>{t('画面字幕 · 本地双语 OCR')}</h3>
            <button
              className="button button--outline button--small"
              type="button"
              disabled={busy || !durationMs}
              onClick={() => void runOcr()}
            >
              {busy ? <LoaderCircle className="spin" size={14} /> : null}
              {busy ? t('正在识别…') : t('识别本句画面')}
            </button>
          </div>
          {preview ? (
            <div className="review-candidate__frames">
              {preview.frames.map((frame, index) => (
                <figure key={`${frame.atMs}-${index}`}>
                  {frame.cropUrl ? (
                    <img src={frame.cropUrl} alt={t('识别画面 {0}', undefined, [index + 1])} />
                  ) : null}
                  <figcaption>
                    {Math.floor(frame.atMs / 60000)}:
                    {String(Math.floor((frame.atMs % 60000) / 1000)).padStart(2, '0')}
                  </figcaption>
                  <p>
                    {frame.lines
                      .filter((line) => line.kept)
                      .map((line) => line.text)
                      .join(' / ') || t('未读到文字')}
                  </p>
                </figure>
              ))}
            </div>
          ) : null}
          <label className="review-candidate__region">
            {t('字幕区域')}
            <StudioSelect
              aria-label={t('OCR字幕区域')}
              value={regionPreset}
              onValueChange={(selectedValue) => changeRegionPreset(selectedValue)}
            >
              <StudioOption value="bottom-double">{t('底部双行')}</StudioOption>
              <StudioOption value="bottom-single">{t('底部单行')}</StudioOption>
              <StudioOption value="full">{t('整幅画面')}</StudioOption>
            </StudioSelect>
            <small>{t('默认底部双行；字幕位置不同可切换区域。')}</small>
          </label>
          {candidateText ? (
            <>
              <InlineTextDiff before={sentence?.text ?? ''} after={candidateText} />
              <button
                type="button"
                className="button button--primary button--small"
                onClick={() => {
                  if (requestFingerprint.current !== currentFingerprint) {
                    setError('本句在识别后已变化，请重新识别后再采用候选。');
                    return;
                  }
                  onApply(candidateText);
                  close();
                }}
              >
                <Check size={14} />
                {t(' 采用字幕候选')}
              </button>
            </>
          ) : null}
          {error ? (
            <p role="alert" className="inline-error">
              {t(error)}
            </p>
          ) : null}
        </section>
        {revisionId && durationMs ? (
          <TranscriptRecognition
            key={`${revisionId}:${sentence?.id}:${sentence?.text}:${sentence?.startMs}:${sentence?.endMs}`}
            materialId={materialId}
            revisionId={revisionId}
            segmentIds={segmentIds}
            sourceText={sentence?.text ?? ''}
            startMs={sentence?.startMs ?? null}
            endMs={sentence?.endMs ?? null}
            durationMs={durationMs}
            model={speechModel}
            configured={speechConfigured}
            disabled={busy || !sentence}
            onBusyChange={onBusyChange}
            onApply={(text) => {
              onApply(text);
              close();
            }}
          />
        ) : null}
      </div>
    </dialog>
  );
}

function isRegionPreset(value: string): value is RegionPreset {
  return value === 'bottom-double' || value === 'bottom-single' || value === 'full';
}
