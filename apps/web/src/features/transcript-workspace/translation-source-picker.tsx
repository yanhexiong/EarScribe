import { StudioSelect, StudioOption } from '../../components/studio-select';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Ban, FileText, Film, Languages, LoaderCircle } from 'lucide-react';
import type {
  TranslationImportCapabilities,
  TranslationImportSource,
  VideoCaptionProbeResult,
  VideoCaptionTrack,
} from '@listening/contracts';
import { translationApi, type SubtitleRegion } from '../../api/proposed';
import { processingRequest } from '../../api/processing';
import { FilePicker } from '../../components/file-picker';
import { useCopy } from '../../i18n/context';
import './translation-source-picker.css';

type SourceKind = TranslationImportSource['kind'];
type OcrEngine = Extract<TranslationImportSource, { kind: 'ocr' }>['engine'];

const SUBTITLE_FILE_LIMIT = 10 * 1024 * 1024;

const REGIONS: Array<{ key: string; title: string; region: SubtitleRegion }> = [
  {
    key: 'bottom-bilingual',
    title: '底部双行',
    region: { top: 0.72, bottom: 1, left: 0, right: 1 },
  },
  { key: 'bottom-single', title: '底部单行', region: { top: 0.84, bottom: 1, left: 0, right: 1 } },
  { key: 'top', title: '顶部', region: { top: 0.03, bottom: 0.2, left: 0, right: 1 } },
];

/** Chinese tracks of the material's video, manual ones first. */
export function chineseTracks(result: VideoCaptionProbeResult): VideoCaptionTrack[] {
  return result.inventory
    .filter((track) => track.usable && /^zh|^cmn|chinese|中文/iu.test(track.language))
    .sort((left, right) => Number(left.kind === 'automatic') - Number(right.kind === 'automatic'));
}

function trackFormat(track: VideoCaptionTrack) {
  return (
    ['vtt', 'srt', 'ass'].find((format) => track.formats.includes(format)) ?? track.formats[0]!
  );
}

/** What the import endpoints accept for a material, loaded once per open picker. */
export function useTranslationCapabilities(materialId: string) {
  const [capabilities, setCapabilities] = useState<TranslationImportCapabilities | null>(null);
  useEffect(() => {
    let current = true;
    translationApi
      .capabilities(materialId)
      .then((value) => current && setCapabilities(value))
      .catch(() => current && setCapabilities(null));
    return () => {
      current = false;
    };
  }, [materialId]);
  return capabilities;
}

export type TranslationSourceChoice =
  /** No separate translation source. */
  | { kind: 'none' }
  /** A source was picked but is not complete yet (no file, no track). */
  | { kind: 'incomplete' }
  | { kind: 'source'; source: TranslationImportSource };

/**
 * The three places Chinese subtitles come from: a file, the video platform, or the picture.
 * `allowNone` adds "no separate source" for acquisition dialogs, where it is the default.
 */
export function TranslationSourcePicker({
  name,
  capabilities,
  allowNone = false,
  noneHint,
  exclude = [],
  onChange,
}: {
  /** Unique per form: radio groups of two pickers must not merge. */
  name: string;
  capabilities: TranslationImportCapabilities | null;
  allowNone?: boolean;
  noneHint?: string;
  /** Sources the surrounding task already covers (the OCR dialog reads the picture itself). */
  exclude?: SourceKind[];
  onChange: (choice: TranslationSourceChoice) => void;
}) {
  const t = useCopy();
  const [kind, setKind] = useState<SourceKind | 'none'>(allowNone ? 'none' : 'subtitle_file');
  const [file, setFile] = useState<{ source: File; text: string } | null>(null);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const pendingFile = useRef<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [probe, setProbe] = useState<VideoCaptionProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState('');
  const [track, setTrack] = useState<VideoCaptionTrack | null>(null);
  const [engine, setEngine] = useState<OcrEngine>('local_bilingual');
  const [regionKey, setRegionKey] = useState(REGIONS[0]!.key);

  const captionUrl = capabilities?.captionTrack.sourceUrl ?? null;
  const captionAvailable = Boolean(capabilities?.captionTrack.available && captionUrl);
  const ocrAvailable = Boolean(capabilities?.ocr.available);
  const tracks = probe ? chineseTracks(probe) : [];
  const offered = (value: SourceKind) => !exclude.includes(value);
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });

  useEffect(() => {
    const onChange = report.current;
    if (kind === 'none') onChange({ kind: 'none' });
    else if (kind === 'subtitle_file')
      onChange(
        file
          ? { kind: 'source', source: { kind, fileName: file.source.name, text: file.text } }
          : { kind: 'incomplete' },
      );
    else if (kind === 'caption_track')
      onChange(
        track
          ? {
              kind: 'source',
              source: {
                kind,
                trackLanguage: track.trackLanguage,
                bucket: track.bucket,
                format: trackFormat(track),
              },
            }
          : { kind: 'incomplete' },
      );
    else
      onChange({
        kind: 'source',
        source: {
          kind,
          engine,
          region: REGIONS.find((item) => item.key === regionKey)!.region,
          sampleFps: 2,
          rangeStartMs: null,
          rangeEndMs: null,
        },
      });
  }, [kind, file, track, engine, regionKey]);

  async function readFile(picked: File | null) {
    pendingFile.current = picked;
    setFileError('');
    setFile(null);
    setPickedFile(null);
    if (!picked) return;
    if (!/\.(srt|vtt|ass|ssa)$/iu.test(picked.name) || picked.size > SUBTITLE_FILE_LIMIT) {
      setFileError('请选择不超过 10 MB 的 SRT、VTT 或 ASS/SSA 字幕文件。');
      return;
    }
    setPickedFile(picked);
    try {
      const text = await picked.text();
      if (pendingFile.current === picked) setFile({ source: picked, text });
    } catch {
      if (pendingFile.current === picked) {
        setPickedFile(null);
        setFileError('无法读取字幕文件。');
      }
    }
  }

  async function inspectTracks() {
    if (!captionUrl) return;
    setProbing(true);
    setProbeError('');
    setTrack(null);
    try {
      const result = await processingRequest<VideoCaptionProbeResult>('/imports/video-captions', {
        method: 'POST',
        body: JSON.stringify({ url: captionUrl, language: 'zh' }),
      });
      setProbe(result);
      setTrack(chineseTracks(result)[0] ?? null);
    } catch (reason) {
      setProbeError(reason instanceof Error ? reason.message : '平台字幕检查失败');
    } finally {
      setProbing(false);
    }
  }

  const option = (
    value: SourceKind | 'none',
    icon: ReactNode,
    title: string,
    hint: string,
    disabled = false,
  ) => (
    <label className={kind === value ? 'is-selected' : ''}>
      <input
        type="radio"
        name={name}
        checked={kind === value}
        disabled={disabled}
        onChange={() => setKind(value)}
      />
      {icon}
      <span>
        <strong>{t(title)}</strong>
        <small>{t(hint)}</small>
      </span>
    </label>
  );

  return (
    <div className="translation-source-picker">
      <fieldset className="translation-source-picker__sources">
        <legend>{t('译文从哪里来')}</legend>
        {allowNone
          ? option(
              'none',
              <Ban size={16} aria-hidden="true" />,
              '不另外导入',
              noneHint ?? '之后可以在校对页「导入译文」或用 AI 补全',
            )
          : null}
        {option(
          'subtitle_file',
          <FileText size={16} aria-hidden="true" />,
          '中文或双语字幕文件',
          'SRT / VTT / ASS，双语字幕只取中文行',
        )}
        {offered('caption_track') &&
          option(
            'caption_track',
            <Languages size={16} aria-hidden="true" />,
            '视频平台的中文字幕',
            captionAvailable
              ? '先检查这个视频有没有中文字幕轨'
              : capabilities?.captionTrack.reason || '这份材料没有可检查的视频链接',
            !captionAvailable,
          )}
        {offered('ocr') &&
          option(
            'ocr',
            <Film size={16} aria-hidden="true" />,
            '识别画面里的中文字幕',
            ocrAvailable
              ? '逐帧识别烧录在画面上的中文行'
              : capabilities?.ocr.reason || '需要视频画面',
            !ocrAvailable,
          )}
      </fieldset>

      {kind === 'subtitle_file' ? (
        <div className="translation-source-picker__field">
          <FilePicker
            label={t('选择字幕文件')}
            accept=".srt,.vtt,.ass,.ssa"
            hint={t('SRT、VTT 或 ASS/SSA，最大 10 MB')}
            file={pickedFile}
            onChange={(picked) => void readFile(picked)}
          />
          {fileError ? (
            <span role="alert" className="inline-error">
              {t(fileError)}
            </span>
          ) : null}
        </div>
      ) : null}
      {kind === 'caption_track' ? (
        <div className="translation-source-picker__field">
          <button
            type="button"
            className="button button--outline button--small"
            disabled={probing}
            onClick={() => void inspectTracks()}
          >
            {probing ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : null}
            {probing ? t('正在检查平台字幕…') : t('检查中文字幕轨')}
          </button>
          {probeError ? (
            <p role="alert" className="inline-error">
              {t(probeError)}
            </p>
          ) : null}
          {probe && !tracks.length ? (
            <p role="status">{t(probe.diagnostic) || t('这个视频没有可用的中文字幕。')}</p>
          ) : null}
          {tracks.length ? (
            <fieldset className="translation-source-picker__tracks">
              <legend>{t('字幕轨')}</legend>
              {tracks.map((item) => (
                <label key={item.bucket + item.trackLanguage}>
                  <input
                    type="radio"
                    name={name + '-track'}
                    checked={track === item}
                    onChange={() => setTrack(item)}
                  />
                  {t('{0}（{1}）· ', '{0} ({1}) · ', [item.language, item.trackLanguage])}
                  {item.kind === 'automatic' ? t('自动字幕') : t('人工字幕')}
                </label>
              ))}
            </fieldset>
          ) : null}
        </div>
      ) : null}
      {kind === 'ocr' ? (
        <div className="translation-source-picker__field translation-source-picker__ocr">
          <label>
            {t('识别引擎')}
            <StudioSelect
              value={engine}
              onValueChange={(selectedValue) => setEngine(selectedValue as OcrEngine)}
            >
              <StudioOption value="local_bilingual">{t('本地中英识别')}</StudioOption>
              <StudioOption value="api">{t('图片模型')}</StudioOption>
            </StudioSelect>
          </label>
          <div
            role="group"
            aria-label={t('字幕位置')}
            className="translation-source-picker__regions"
          >
            {REGIONS.map((item) => (
              <button
                type="button"
                key={item.key}
                aria-pressed={regionKey === item.key}
                className={
                  'button button--small ' +
                  (regionKey === item.key ? 'button--primary' : 'button--outline')
                }
                onClick={() => setRegionKey(item.key)}
              >
                {t(item.title)}
              </button>
            ))}
          </div>
          <small>{t('只有中文行进入译文，英文行不会改动原文。')}</small>
        </div>
      ) : null}
    </div>
  );
}
