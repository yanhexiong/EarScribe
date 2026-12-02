import { StudioSelect, StudioOption } from '../../components/studio-select';
import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { PlatformSettingsLink } from '../../platform/links';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { SubtitleOcrEngineKind, TranscriptCapabilities } from '@listening/contracts';
import { formatDuration } from '../../lib/format';
import { maxBoundaryPaddingMs, parsePaddingMs } from '../../lib/ocr-evidence';
import type { SubtitleRegion } from '../../api/proposed';
import { LocalRuntimeInstall } from './local-runtime-install';
import { CapabilityGate, useImportCapabilities } from '../../components/capability-gate';
import { OcrRegionPresets, type RegionPreset } from './ocr-region-presets';

type LineMode = 'bilingual' | 'english' | 'all';
type Segmentation = 'sentence' | 'cue';
type Timing = 'align' | 'subtitle';

export function OcrSettingsPanel({
  capabilities,
  capabilitiesError,
  engine,
  localAvailable,
  apiAvailable,
  lineMode,
  wholeMaterial,
  durationMs,
  startText,
  endText,
  sampleFps,
  segmentation,
  timing,
  paddingStart,
  paddingEnd,
  paddingError,
  detecting,
  detectDisabled,
  selectedPreset,
  detectWarning,
  startError,
  onEngineChange,
  onLineModeChange,
  onWholeMaterialChange,
  onStartTextChange,
  onEndTextChange,
  onSampleFpsChange,
  onSegmentationChange,
  onTimingChange,
  onPaddingStartChange,
  onPaddingEndChange,
  onPresetSelect,
  onDetect,
  onRuntimeInstalled,
  children,
}: {
  capabilities: TranscriptCapabilities | null;
  capabilitiesError: string;
  engine: SubtitleOcrEngineKind;
  localAvailable: boolean;
  apiAvailable: boolean;
  lineMode: LineMode;
  wholeMaterial: boolean;
  durationMs: number;
  startText: string;
  endText: string;
  sampleFps: 2 | 4 | 8;
  segmentation: Segmentation;
  timing: Timing;
  paddingStart: string;
  paddingEnd: string;
  paddingError: string;
  detecting: boolean;
  detectDisabled: boolean;
  selectedPreset: RegionPreset | null;
  detectWarning: string;
  startError: string;
  onEngineChange: (engine: SubtitleOcrEngineKind) => void;
  onLineModeChange: (mode: LineMode) => void;
  onWholeMaterialChange: (whole: boolean) => void;
  onStartTextChange: (value: string) => void;
  onEndTextChange: (value: string) => void;
  onSampleFpsChange: (fps: 2 | 4 | 8) => void;
  onSegmentationChange: (value: Segmentation) => void;
  onTimingChange: (value: Timing) => void;
  onPaddingStartChange: (value: string) => void;
  onPaddingEndChange: (value: string) => void;
  onPresetSelect: (preset: RegionPreset, region: SubtitleRegion) => void;
  onDetect: () => void;
  /** Re-reads the engine state after the offline runtime install ends. */
  onRuntimeInstalled: () => void;
  children?: ReactNode;
}) {
  const t = useCopy();
  const { capabilities: components, refresh } = useImportCapabilities();
  const gate = components?.find((view) => view.id === 'subtitle-ocr');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  return (
    <div className="transcript-ocr-dialog__settings">
      <fieldset>
        <legend>{t('识别引擎')}</legend>
        <label className="transcript-ocr-dialog__select-row">
          <StudioSelect
            value={engine}
            onValueChange={(selectedValue) =>
              onEngineChange(selectedValue as SubtitleOcrEngineKind)
            }
            aria-label={t('识别引擎')}
          >
            <StudioOption value="local_bilingual">
              {localAvailable
                ? t('本地双语 · 推荐')
                : t('本地双语 · 需安装组件', 'Local bilingual (setup required)')}
            </StudioOption>
            <StudioOption value="local_english">
              {localAvailable
                ? t('本地英文')
                : t('本地英文 · 需安装组件', 'Local English (setup required)')}
            </StudioOption>
            <StudioOption value="api">{t('视觉 API · 上传画面')}</StudioOption>
          </StudioSelect>
          {engine.startsWith('local') ? (
            <span className={localAvailable ? 'is-ready' : 'is-unready'}>
              {localAvailable ? t('已安装 · CPU') : t('未配置 · 本地 OCR 未安装')}
            </span>
          ) : (
            <span className={apiAvailable ? 'is-ready' : 'is-unready'}>
              {apiAvailable
                ? t('已配置 · {0}', undefined, [capabilities?.ocr.api.model ?? '视觉模型'])
                : t('未配置 · 去设置')}
            </span>
          )}
        </label>
        {engine.startsWith('local') && !localAvailable ? (
          <div className="transcript-ocr-dialog__setup" role="alert">
            {gate && gate.status !== 'ready' ? (
              <CapabilityGate
                capability={gate}
                onRefresh={() => {
                  refresh();
                  onRuntimeInstalled();
                }}
              />
            ) : (
              <LocalRuntimeInstall
                reason={capabilities?.ocr.local.reason || '本地 OCR 环境不可用。'}
                onSettled={onRuntimeInstalled}
              />
            )}
          </div>
        ) : null}
        {engine === 'api' ? (
          <p className="transcript-ocr-dialog__notice" role="note">
            <AlertTriangle size={15} />
            {t('试识别和整段识别会把画面发送给视觉服务，并可能产生费用。')}
            <PlatformSettingsLink>{t('查看设置')}</PlatformSettingsLink>
          </p>
        ) : null}
      </fieldset>

      <label className="transcript-ocr-dialog__setting">
        <span>{t('字幕行处理')}</span>
        <StudioSelect
          value={lineMode}
          onValueChange={(selectedValue) => onLineModeChange(selectedValue as LineMode)}
        >
          <StudioOption value="bilingual">{t('英文作原文，中文作译文')}</StudioOption>
          <StudioOption value="english">{t('仅保留英文原文')}</StudioOption>
          <StudioOption value="all">{t('保留字幕区域全部文字')}</StudioOption>
        </StudioSelect>
      </label>
      <label className="transcript-ocr-dialog__setting">
        <span>{t('识别范围')}</span>
        <StudioSelect
          value={wholeMaterial ? 'whole' : 'custom'}
          onValueChange={(selectedValue) => onWholeMaterialChange(selectedValue === 'whole')}
        >
          <StudioOption value="whole">
            {t('全片 · {0}', undefined, [formatDuration(durationMs)])}
          </StudioOption>
          <StudioOption value="custom">{t('自定义时间段')}</StudioOption>
        </StudioSelect>
      </label>
      {!wholeMaterial ? (
        <div className="transcript-ocr-dialog__range-fields">
          <label>
            {t('开始（秒）')}
            <input
              type="number"
              min={0}
              max={durationMs / 1000}
              step={0.1}
              value={startText}
              onChange={(event) => onStartTextChange(event.target.value)}
            />
          </label>
          <label>
            {t('结束（秒）')}
            <input
              type="number"
              min={0.1}
              max={durationMs / 1000}
              step={0.1}
              value={endText}
              onChange={(event) => onEndTextChange(event.target.value)}
            />
          </label>
        </div>
      ) : null}
      {children}

      <details
        className="transcript-ocr-dialog__advanced"
        open={advancedOpen}
        onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
      >
        <StudioSummary>{t('高级设置')}</StudioSummary>
        <label>
          {t('取样频率')}
          <StudioSelect
            value={sampleFps}
            onValueChange={(selectedValue) => onSampleFpsChange(Number(selectedValue) as 2 | 4 | 8)}
          >
            <StudioOption value={2}>{t('每秒2帧')}</StudioOption>
            <StudioOption value={4}>{t('每秒4帧')}</StudioOption>
            <StudioOption value={8}>{t('每秒8帧')}</StudioOption>
          </StudioSelect>
        </label>
        <label>
          {t('断句')}
          <StudioSelect
            value={segmentation}
            onValueChange={(selectedValue) => onSegmentationChange(selectedValue as Segmentation)}
          >
            <StudioOption value="sentence">{t('合并为完整句子')}</StudioOption>
            <StudioOption value="cue">{t('保留字幕时间片段')}</StudioOption>
          </StudioSelect>
        </label>
        <label>
          {t('时间校准')}
          <StudioSelect
            value={timing}
            onValueChange={(selectedValue) => onTimingChange(selectedValue as Timing)}
          >
            <StudioOption value="align">{t('结合音频对齐')}</StudioOption>
            <StudioOption value="subtitle">{t('保留字幕时间')}</StudioOption>
          </StudioSelect>
        </label>
        <fieldset className="transcript-ocr-dialog__protection" disabled={timing !== 'align'}>
          <legend>{t('句首/句尾保护（毫秒）')}</legend>
          <label>
            {t('开始')}
            <input
              type="number"
              min={0}
              max={maxBoundaryPaddingMs}
              step={10}
              value={paddingStart}
              aria-invalid={Boolean(paddingError && parsePaddingMs(paddingStart) === null)}
              onChange={(event) => onPaddingStartChange(event.target.value)}
            />
          </label>
          <label>
            {t('结束')}
            <input
              type="number"
              min={0}
              max={maxBoundaryPaddingMs}
              step={10}
              value={paddingEnd}
              aria-invalid={Boolean(paddingError && parsePaddingMs(paddingEnd) === null)}
              onChange={(event) => onPaddingEndChange(event.target.value)}
            />
          </label>
          {paddingError ? <small role="alert">{t(paddingError)}</small> : null}
        </fieldset>
      </details>
      <OcrRegionPresets
        selected={selectedPreset}
        detectDisabled={detectDisabled}
        detecting={detecting}
        onSelect={onPresetSelect}
        onDetect={onDetect}
      />
      {detectWarning ? (
        <p className="transcript-ocr-dialog__note" role="status">
          {t(detectWarning)}
        </p>
      ) : null}
      {capabilitiesError ? (
        <p className="transcript-ocr-dialog__error" role="alert">
          {t(capabilitiesError)}
        </p>
      ) : null}
      {startError ? (
        <p className="transcript-ocr-dialog__error" role="alert">
          {t(startError)}
        </p>
      ) : null}
    </div>
  );
}
