import { useCopy } from '../../i18n/context';
import { FileText } from 'lucide-react';
import type { VideoCaptionProbeResult } from '@listening/contracts';
import { VideoCaptionProbe } from '../../components/video-caption-probe';

export function ExistingTextOption({
  materialId,
  sourceUrl,
  selected,
  recommended,
  captionProbe,
  onSelect,
  onCaptionProbe,
  onImport,
}: {
  materialId: string;
  sourceUrl: string | null;
  selected: boolean;
  recommended: boolean;
  captionProbe: VideoCaptionProbeResult | null;
  onSelect: () => void;
  onCaptionProbe: (result: VideoCaptionProbeResult) => void;
  onImport: () => void;
}) {
  const t = useCopy();
  return (
    <div className="transcript-acquisition__existing-option">
      <label className={selected ? 'is-selected' : ''}>
        <input
          type="radio"
          name={'transcript-source-' + materialId}
          value="existing-text"
          checked={selected}
          onChange={onSelect}
        />
        <FileText size={18} aria-hidden="true" />
        <span className="transcript-acquisition__choice-copy">
          <strong>
            {t('导入已有原文或字幕文件')}
            {recommended ? (
              <span className="transcript-acquisition__recommended">{t('推荐')}</span>
            ) : null}
          </strong>
          <small>
            {captionProbe?.selected
              ? t('已发现平台字幕轨 · 可导入后与音频对齐')
              : t('粘贴文本或导入 SRT/VTT，再自动对齐或自己打时间轴')}
          </small>
        </span>
      </label>
      {selected ? (
        <div className="transcript-acquisition__existing-actions">
          {sourceUrl ? (
            <VideoCaptionProbe url={sourceUrl} language="en" onResult={onCaptionProbe} />
          ) : null}
          <button type="button" className="button button--quiet button--small" onClick={onImport}>
            <FileText size={15} aria-hidden="true" />
            {t('粘贴或导入字幕文件')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
