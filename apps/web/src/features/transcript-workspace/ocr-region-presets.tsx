import { useCopy } from '../../i18n/context';
import { LoaderCircle, WandSparkles } from 'lucide-react';
import type { SubtitleRegion } from '../../api/proposed';

export type RegionPreset = 'bottom-bilingual' | 'bottom-single' | 'top' | 'auto';
export const defaultSubtitleRegion: SubtitleRegion = {
  top: 0.72,
  bottom: 1,
  left: 0,
  right: 1,
};

const presets: Array<{
  key: Exclude<RegionPreset, 'auto'>;
  title: string;
  region: SubtitleRegion;
}> = [
  {
    key: 'bottom-bilingual',
    title: '底部双行',
    region: defaultSubtitleRegion,
  },
  {
    key: 'bottom-single',
    title: '底部单行',
    region: { top: 0.84, bottom: 1, left: 0, right: 1 },
  },
  { key: 'top', title: '顶部', region: { top: 0.03, bottom: 0.2, left: 0, right: 1 } },
];

export function OcrRegionPresets({
  selected,
  detectDisabled,
  detecting,
  onSelect,
  onDetect,
}: {
  selected: RegionPreset | null;
  detectDisabled: boolean;
  detecting: boolean;
  onSelect: (preset: RegionPreset, region: SubtitleRegion) => void;
  onDetect: () => void;
}) {
  const t = useCopy();
  return (
    <fieldset className="transcript-ocr-dialog__preset-control">
      <legend>{t('字幕选区')}</legend>
      <div className="transcript-ocr-dialog__presets" role="group" aria-label={t('常用字幕位置')}>
        {presets.map((preset) => (
          <button
            type="button"
            key={preset.key}
            aria-pressed={selected === preset.key}
            className={selected === preset.key ? 'is-selected' : ''}
            onClick={() => onSelect(preset.key, preset.region)}
          >
            {t(preset.title)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={selected === 'auto'}
          className={selected === 'auto' ? 'is-selected' : ''}
          disabled={detectDisabled}
          onClick={onDetect}
        >
          {detecting ? <LoaderCircle className="spin" size={14} /> : <WandSparkles size={14} />}
          {t('自动检测')}
        </button>
      </div>
    </fieldset>
  );
}
