import {
  Captions,
  Clapperboard,
  FileText,
  Headphones,
  Link2,
  Radio,
  ScanText,
  Search,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  bilibiliVideoId,
  videoImportChannel,
  type ImportChannel,
  type ImportChannelId,
  type ImportLinkDetection,
  type ImportRuleOptions,
  type UrlImportInput,
  type WebImportPreview,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { importRuleApi, ImportRuleSelector } from '../features/import-rules';
import { useLanguage } from '../i18n/context';
import { CapabilityGate, useImportCapabilities } from './capability-gate';
import { CollectionPicker } from './collection-picker';
import { DownloadProxySettingsLink } from './import-guidance';
import { StudioOption, StudioSelect } from './studio-select';
import { StudioSummary } from './studio-summary';
import { VideoCaptionProbe } from './video-caption-probe';
import './link-import-hub.css';

const channels = [
  {
    id: 'bilibili',
    zh: 'B站',
    en: 'Bilibili',
    format: 'bilibili.com / b23.tv',
    icon: Clapperboard,
    capability: 'video-import',
    hint: 'https://www.bilibili.com/video/BV…',
  },
  {
    id: 'youtube',
    zh: 'YouTube',
    en: 'YouTube',
    format: 'youtube.com / youtu.be',
    icon: Clapperboard,
    capability: 'video-import',
    hint: 'https://www.youtube.com/watch?v=…',
  },
  {
    id: 'podcast',
    zh: '播客 / RSS',
    en: 'Podcast / RSS',
    format: 'RSS / Atom',
    icon: Radio,
    capability: 'local-media',
    hint: 'https://example.com/feed.xml',
  },
  {
    id: 'direct-media',
    zh: '媒体直链',
    en: 'Direct media',
    format: 'MP3 / M4A / MP4',
    icon: Headphones,
    capability: 'local-media',
    hint: 'https://example.com/episode.mp3',
  },
  {
    id: 'transcript',
    zh: '字幕与原文链接',
    en: 'Subtitle and transcript links',
    format: 'SRT / VTT / TXT',
    icon: FileText,
    capability: null,
    hint: 'https://example.com/transcript.srt',
  },
] as const;
type LinkChannel = (typeof channels)[number]['id'];

function validLink(value: string) {
  if (bilibiliVideoId.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

function mediaLabel(value: string): string {
  const url = new URL(value);
  return url.pathname.split('/').filter(Boolean).at(-1) || url.hostname;
}

export function LinkImportHub() {
  const api = useApi();
  const { t, locale } = useLanguage();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const requestedChannel = channels.find((item) => item.id === search.get('channel'))?.id;
  const { capabilities, refresh } = useImportCapabilities();
  const [registeredChannels, setRegisteredChannels] = useState<ImportChannel[]>([]);
  const urlInput = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [url, setUrl] = useState('');
  const [channelHint, setChannelHint] = useState<LinkChannel | null>(requestedChannel ?? null);
  const [detected, setDetected] = useState<{ input: string; result: ImportLinkDetection }>();
  const [rule, setRule] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<ImportRuleOptions>({});
  const [collectionId, setCollection] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [audioUrl, setAudio] = useState('');
  const [transcriptUrl, setTranscript] = useState('');
  const [preview, setPreview] = useState<WebImportPreview>();
  const [episode, setEpisode] = useState('');
  const [track, setTrack] = useState('');
  const [gated, setGated] = useState<'video-import' | 'local-media' | 'subtitle-ocr' | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [invalidUrl, setInvalidUrl] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const source = url.trim();
  const match = detected?.input === source ? detected.result : undefined;
  const channel: ImportChannelId =
    match?.channel ?? videoImportChannel(source) ?? channelHint ?? 'unknown';
  const channelInfo = channels.find((item) => item.id === channel);
  const video = channel === 'bilibili' || channel === 'youtube' || overrides.kind === 'video';
  const channelDependency =
    registeredChannels.find((item) => item.id === channel)?.capabilityIds[0] ??
    channelInfo?.capability;
  const dependencyId = video
    ? 'video-import'
    : audioUrl.trim() || match?.kind === 'audio' || channelDependency === 'local-media'
      ? 'local-media'
      : null;
  const dependency = capabilities?.find((item) => item.id === dependencyId);
  const blocked = Boolean(dependencyId && dependency?.status !== 'ready');
  const currentGate = capabilities?.find((item) => item.id === gated);
  const ocr = capabilities?.find((item) => item.id === 'subtitle-ocr');
  const selectedEpisode = preview?.episodes?.find((item) => item.audioUrl === episode);

  useEffect(() => {
    const pending = new AbortController();
    void importRuleApi
      .channels(pending.signal)
      .then((items) => {
        if (!pending.signal.aborted) setRegisteredChannels(items);
      })
      .catch(() => undefined);
    return () => pending.abort();
  }, []);

  useEffect(() => {
    if (!validLink(source)) return;
    const pending = new AbortController();
    const timer = window.setTimeout(() => {
      void importRuleApi
        .detect(source, undefined, pending.signal)
        .then((result) => {
          if (!pending.signal.aborted) setDetected({ input: source, result });
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      pending.abort();
      window.clearTimeout(timer);
    };
  }, [source]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (busy !== 'preview') return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      600,
    );
    return () => window.clearInterval(timer);
  }, [busy]);

  function clearPreview() {
    controller.current?.abort();
    setBusy(null);
    setError('');
    setInvalidUrl(false);
    setPreviewFailed(false);
    setStatusMessage('');
    setPreview(undefined);
    setEpisode('');
    setTrack('');
  }
  function requestInput(): UrlImportInput {
    return {
      url: source,
      kind: overrides.kind ?? 'auto',
      importRuleId: rule ?? undefined,
      contentType: overrides.contentType,
      language: overrides.language,
      parsingOptions: overrides.parsingOptions,
      title: title.trim() || selectedEpisode?.title || undefined,
      audioUrl: audioUrl.trim() || selectedEpisode?.audioUrl || track || undefined,
      transcriptUrl: transcriptUrl.trim() || selectedEpisode?.transcriptUrl || undefined,
    };
  }
  function canContinue() {
    if (!validLink(source)) {
      setInvalidUrl(true);
      urlInput.current?.focus();
      setError(
        t(
          '请输入有效的 HTTPS 链接或 B 站 BV / AV 编号。',
          'Enter a valid HTTPS link or a Bilibili BV / AV ID.',
        ),
      );
      return false;
    }
    if ([audioUrl.trim(), transcriptUrl.trim()].some((value) => value && !validLink(value))) {
      setError(
        t(
          '请检查补充链接是否为有效的 HTTPS 地址。',
          'Check that the additional links use valid HTTPS addresses.',
        ),
      );
      return false;
    }
    if (blocked && dependencyId) {
      setGated(dependencyId);
      return false;
    }
    return true;
  }
  function showFailure(reason: unknown, fallback: string) {
    const translated = reason instanceof Error ? t(reason.message) : fallback;
    setError(
      locale === 'en' && /[\p{Script=Han}，；。！]/u.test(translated) ? fallback : translated,
    );
  }
  async function analyze() {
    if (!canContinue()) return;
    clearPreview();
    const pending = new AbortController();
    controller.current = pending;
    setElapsed(0);
    setBusy('preview');
    try {
      const result = await api.previewUrl(requestInput(), pending.signal);
      if (!pending.signal.aborted) {
        setPreview(result);
        setEpisode(result.episodes?.[0]?.audioUrl ?? '');
        if (!result.episodes?.length && result.audioUrls.length > 1) setTrack(result.audioUrls[0]);
      }
    } catch (reason) {
      if (!pending.signal.aborted) {
        setPreviewFailed(true);
        showFailure(
          reason,
          t(
            '链接无法解析。请检查地址，或在高级选项中提供音频和原文链接。',
            'This link could not be analyzed. Check the URL or add audio and a transcript under More link options.',
          ),
        );
      }
    } finally {
      if (controller.current === pending) {
        controller.current = null;
        setBusy(null);
      }
    }
  }

  function cancelAnalysis() {
    clearPreview();
    setStatusMessage(t('链接分析已取消。', 'Link analysis canceled.'));
  }
  async function startImport() {
    setError('');
    if (!canContinue()) return;
    if (!preview && !audioUrl.trim() && (channel === 'unknown' || channel === 'podcast')) {
      await analyze();
      return;
    }
    if (preview?.episodes?.length && !selectedEpisode) {
      setError(t('请选择一个播客单集。', 'Choose a podcast episode.'));
      return;
    }
    setBusy('import');
    try {
      const result = await api.importUrl({ ...requestInput(), collectionId });
      navigate(result.jobId ? '/jobs?task=' + encodeURIComponent(result.jobId) : '/jobs');
    } catch (reason) {
      showFailure(
        reason,
        t(
          '无法开始导入，请检查链接后重试。',
          'Could not start the import. Check the link and try again.',
        ),
      );
      setBusy(null);
    }
  }

  return (
    <div className="link-import-hub">
      <section
        className="link-import-channels"
        aria-label={t('支持的链接渠道', 'Supported link channels')}
      >
        {channels.map(({ id, zh, en, format, icon: Icon, capability }) => {
          const status = capabilities?.find((item) => item.id === capability)?.status;
          const locked = status !== undefined && status !== 'ready';
          return (
            <button
              key={id}
              type="button"
              className="link-import-channel"
              aria-pressed={channel === id}
              aria-disabled={locked || undefined}
              onClick={() => {
                setChannelHint(id);
                setGated(locked ? capability : null);
                if (!locked) urlInput.current?.focus();
              }}
            >
              <Icon size={19} aria-hidden="true" />
              <span>
                <strong>{t(zh, en)}</strong>
                <small>{format}</small>
              </span>
              {locked ? (
                <span className="link-import-channel__status">
                  {t('需安装组件', 'Setup required')}
                </span>
              ) : null}
            </button>
          );
        })}
      </section>
      <div className="link-import-layout">
        <form
          className="link-import-form"
          onSubmit={(event) => {
            event.preventDefault();
            void startImport();
          }}
        >
          <label className="field-label" htmlFor="link-import-url">
            {t('材料链接', 'Material link')}
          </label>
          <div className="link-import-form__url">
            <input
              id="link-import-url"
              ref={urlInput}
              value={url}
              inputMode="url"
              maxLength={8000}
              aria-required="true"
              aria-invalid={invalidUrl || undefined}
              aria-describedby={invalidUrl ? 'link-import-error' : undefined}
              placeholder={channelInfo?.hint ?? 'https://…'}
              onChange={(event) => {
                clearPreview();
                setUrl(event.target.value);
                setRule(null);
                setChannelHint(null);
              }}
            />
            <button
              type="button"
              className="button button--outline"
              aria-disabled={blocked || undefined}
              disabled={busy === 'import'}
              onClick={() => (busy === 'preview' ? cancelAnalysis() : void analyze())}
            >
              <Search size={16} aria-hidden="true" />
              {busy === 'preview'
                ? t('取消分析', 'Cancel analysis')
                : t('分析链接', 'Analyze link')}
            </button>
          </div>
          <ImportRuleSelector
            channel={channel}
            value={rule}
            detectedRuleId={match?.ruleId}
            targetUrl={match?.url}
            onValueChange={(value) => {
              clearPreview();
              setRule(value);
            }}
            overrides={overrides}
            onOverridesChange={(value) => {
              clearPreview();
              setOverrides(value);
            }}
          />
          <CollectionPicker value={collectionId} onChange={setCollection} />
          <details className="link-import-form__details">
            <StudioSummary>{t('更多链接选项', 'More link options')}</StudioSummary>
            <div className="link-import-fields">
              <label className="field-label">
                {t('材料标题（可选）', 'Material title (optional)')}
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={300}
                />
              </label>
              <label className="field-label">
                {t('音频链接（可选）', 'Audio link (optional)')}
                <input
                  value={audioUrl}
                  inputMode="url"
                  onChange={(event) => {
                    clearPreview();
                    setAudio(event.target.value);
                  }}
                />
              </label>
              <label className="field-label">
                {t('原文或字幕链接（可选）', 'Transcript or subtitle link (optional)')}
                <input
                  value={transcriptUrl}
                  inputMode="url"
                  onChange={(event) => {
                    clearPreview();
                    setTranscript(event.target.value);
                  }}
                />
              </label>
            </div>
          </details>
          {busy === 'preview' ? (
            <p role="status">
              {t('正在分析，已等待 {0} 秒。', 'Analyzing link · {0}s elapsed', [elapsed])}
            </p>
          ) : null}
          {statusMessage ? <p role="status">{statusMessage}</p> : null}
          {error ? (
            <div className="inline-error" role="alert" id="link-import-error">
              <p>{error}</p>
              {previewFailed ? <DownloadProxySettingsLink /> : null}
            </div>
          ) : null}
          {preview ? (
            <section
              className="link-import-analysis"
              aria-label={t('链接分析结果', 'Link analysis result')}
            >
              <h2>{title.trim() || preview.title}</h2>
              {preview.episodes?.length ? (
                <label className="field-label">
                  {t('播客单集', 'Podcast episode')}
                  <StudioSelect value={episode} onValueChange={setEpisode}>
                    {preview.episodes.map((item) => (
                      <StudioOption key={item.audioUrl} value={item.audioUrl}>
                        {item.title}
                      </StudioOption>
                    ))}
                  </StudioSelect>
                </label>
              ) : null}
              {!preview.episodes?.length && preview.audioUrls.length > 1 ? (
                <label className="field-label">
                  {t('选择音轨', 'Choose audio track')}
                  <StudioSelect value={track} onValueChange={setTrack}>
                    {preview.audioUrls.map((address) => (
                      <StudioOption key={address} value={address}>
                        {mediaLabel(address)}
                      </StudioOption>
                    ))}
                  </StudioSelect>
                </label>
              ) : null}
              <div className="link-import-analysis__badges">
                {preview.videoCaptions?.status === 'unavailable' ? (
                  <span>{t('平台元信息未能读取', 'Platform metadata is unavailable')}</span>
                ) : preview.contentKind === 'video_metadata' ? (
                  <span>
                    <Captions size={15} />
                    {t('已读取视频信息', 'Video metadata found')}
                  </span>
                ) : null}
                {preview.videoCaptions?.status === 'login_required' ? (
                  <span>{t('平台要求登录验证', 'The platform requires sign-in')}</span>
                ) : preview.videoCaptions?.trackCount ? (
                  <span>
                    {t('{0} 条字幕轨', '{0} subtitle tracks', [preview.videoCaptions.trackCount])}
                  </span>
                ) : null}
                {preview.contentKind === 'transcript' || preview.textCharacters > 0 ? (
                  <span>
                    <FileText size={15} />
                    {t('已找到可导入的原文或字幕', 'Transcript or subtitles found')}
                  </span>
                ) : null}
                {preview.audioUrls.length ? (
                  <span>
                    <Headphones size={15} />
                    {t('{0} 条媒体链接', '{0} media links', [preview.audioUrls.length])}
                  </span>
                ) : null}
              </div>
            </section>
          ) : null}
          {video && dependency?.status === 'ready' && validLink(source) ? (
            <VideoCaptionProbe
              url={match?.url ?? source}
              language={overrides.language?.sourceLanguage ?? 'en'}
            />
          ) : null}
          <div className="link-import-form__actions">
            <button
              type="submit"
              className="button button--primary"
              aria-disabled={blocked || undefined}
              disabled={busy !== null}
            >
              <Link2 size={16} aria-hidden="true" />
              {busy === 'import'
                ? t('正在创建任务…', 'Creating task…')
                : t('创建导入任务', 'Create import task')}
            </button>
          </div>
        </form>
        <aside className="link-import-side">
          <h2>{t('视频与画面字幕', 'Video and on-screen subtitles')}</h2>
          <p>
            {t(
              '优先使用平台字幕。视频画面里的字幕可以在导入后提取。',
              'Use platform captions first. Extract subtitles embedded in the video after importing.',
            )}
          </p>
          <button
            type="button"
            className="button button--outline link-import-side__ocr"
            aria-disabled={ocr?.status !== 'ready' || undefined}
            aria-expanded={gated === 'subtitle-ocr'}
            onClick={() => setGated((value) => (value === 'subtitle-ocr' ? null : 'subtitle-ocr'))}
          >
            <ScanText size={16} aria-hidden="true" />
            {t('视频画面字幕转字幕', 'Extract on-screen subtitles')}
            {ocr && ocr.status !== 'ready' ? (
              <span className="link-import-channel__status">
                {t('需安装组件', 'Setup required')}
              </span>
            ) : null}
          </button>
          {currentGate ? (
            <CapabilityGate
              capability={currentGate}
              showReady
              onRefresh={refresh}
              buttonLabel={t('前往环境管理安装', 'Install in Extensions')}
            />
          ) : null}
          {!capabilities ? (
            <p role="status">{t('正在检查组件状态…', 'Checking components…')}</p>
          ) : null}
          <Link to="/discover?tab=sources" className="text-link">
            {t('浏览精选练习与考试音源', 'Browse curated practice and exam sources')}
          </Link>
        </aside>
      </div>
    </div>
  );
}
