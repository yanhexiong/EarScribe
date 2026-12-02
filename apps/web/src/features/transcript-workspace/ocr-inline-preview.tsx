import { useCopy } from '../../i18n/context';
import { LoaderCircle } from 'lucide-react';
import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';
import type { SubtitleOcrEngineKind } from '@listening/contracts';
import { formatDuration } from '../../lib/format';

type LineMode = 'bilingual' | 'english' | 'all';
type PreviewOrigin = 'automatic' | 'manual' | 'sample';
type PreviewLineKind = 'original' | 'translation' | 'kept' | 'background';

export function OcrInlinePreview({
  engine,
  localAvailable,
  apiAvailable,
  lineMode,
  busy,
  elapsed,
  current,
  isCurrent,
  origin,
  error,
  onCancel,
  onApiPreview,
}: {
  engine: SubtitleOcrEngineKind;
  localAvailable: boolean;
  apiAvailable: boolean;
  lineMode: LineMode;
  busy: boolean;
  elapsed: number;
  current: SubtitleOcrPreviewFrame | null;
  isCurrent: boolean;
  origin: PreviewOrigin | null;
  error: string;
  onCancel: () => void;
  onApiPreview: () => void;
}) {
  const t = useCopy();
  const lines = current?.lines
    .map((line) => ({ line, kind: previewLineKind(line, lineMode) }))
    .sort((left, right) => previewLinePriority(left.kind) - previewLinePriority(right.kind));

  return (
    <section className="transcript-ocr-dialog__inline-preview" aria-live="polite" aria-busy={busy}>
      <div className="transcript-ocr-dialog__inline-preview-head">
        <strong>{t('试识别当前帧')}</strong>
        {busy ? (
          <div className="transcript-ocr-dialog__preview-wait">
            <span role="status">
              <LoaderCircle className="spin" size={14} />
              {t(' 正在试识别，已等待 {0} 秒。', undefined, [elapsed])}
            </span>
            <button type="button" className="button button--quiet button--small" onClick={onCancel}>
              {t('取消试识别')}
            </button>
          </div>
        ) : null}
      </div>
      {engine === 'api' ? (
        <button
          type="button"
          className="button button--outline button--small"
          disabled={!apiAvailable || busy}
          onClick={onApiPreview}
        >
          {t('明确发送当前帧试识别')}
        </button>
      ) : !localAvailable ? (
        <p>{t('安装本地 OCR 后，移动时间和选区会自动试识别。')}</p>
      ) : null}
      {isCurrent && lines?.length ? (
        <ul className="transcript-ocr-dialog__preview-lines">
          {lines.map(({ line, kind }, index) => {
            const label = previewLineLabel(line, kind);
            return (
              <li
                key={`${line.language}-${line.text}-${index}`}
                data-kept={line.kept}
                data-preview-kind={kind}
              >
                <span>
                  {line.language === 'en' ? 'EN' : line.language === 'zh' ? t('中') : t('文字')}
                </span>
                <p>{line.text}</p>
                {label ? <small>{t(label)}</small> : null}
              </li>
            );
          })}
        </ul>
      ) : current && !isCurrent ? (
        <p role="status">
          {busy
            ? t('正在识别当前画面；上一次结果已隐藏。')
            : engine === 'api'
              ? t('画面或选区已变化；上一次结果已隐藏，请明确试识别。')
              : t('画面或选区已变化；上一次结果已隐藏。')}
        </p>
      ) : (
        <p>
          {busy
            ? t('正在识别当前画面。')
            : engine === 'api'
              ? t('视觉 API 不会自动调用。点击上方按钮后，当前帧会发送给视觉服务。')
              : !localAvailable
                ? t('本地 OCR 未配置，安装后会自动试识别。')
                : origin === 'automatic'
                  ? t('拖动画面或调整选区后自动识别当前帧。')
                  : t('试识别结果将在这里显示。')}
        </p>
      )}
      {error ? (
        <p className="transcript-ocr-dialog__error" role="alert">
          {t(error)}
        </p>
      ) : null}
      {isCurrent && current ? (
        <small>{t('当前帧 · {0}', undefined, [formatDuration(current.atMs)])}</small>
      ) : null}
    </section>
  );
}

function previewLineKind(line: SubtitleOcrPreviewLine, lineMode: LineMode): PreviewLineKind {
  if (line.language === 'en' && line.kept) return 'original';
  if (
    line.language === 'zh' &&
    lineMode === 'bilingual' &&
    (line.kept || line.translationEvidence?.useAsTranslation)
  )
    return 'translation';
  return line.kept ? 'kept' : 'background';
}

function previewLinePriority(kind: PreviewLineKind): number {
  return kind === 'original' ? 0 : kind === 'translation' ? 1 : kind === 'kept' ? 2 : 3;
}

function previewLineLabel(line: SubtitleOcrPreviewLine, kind: PreviewLineKind): string | null {
  if (kind === 'original') return '英文原文';
  if (kind === 'translation')
    return line.translationEvidence?.needsReview ? '中文译文候选 · 待检查' : '中文译文';
  if (kind === 'background') return '不进入原文';
  return null;
}
