import { LoaderCircle, Plus, Square, Volume2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MaterialDetail } from '@listening/contracts';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';
import type { ProviderStatus } from '../lib/provider-status';
import { PlatformSettingsLink } from '../platform/links';
import './tts-actions.css';

function useTtsStatus(enabled: boolean) {
  const api = useApi();
  const [status, setStatus] = useState<ProviderStatus>('loading');
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    async function refresh() {
      try {
        const settings = await api.getModelSettings();
        if (live) setStatus(settings.resolvedFeatures.tts?.available ? 'ready' : 'missing');
      } catch {
        if (live) setStatus('unavailable');
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [api, enabled]);
  return status;
}

function TtsSettingsHint({ status }: { status: ProviderStatus }) {
  const t = useCopy();
  if (status === 'ready') return null;
  if (status === 'loading')
    return (
      <small role="status">{t('正在检查语音合成设置…', 'Checking text-to-speech settings…')}</small>
    );
  return (
    <small className="tts-actions__hint">
      {status === 'missing'
        ? t('尚未配置语音合成模型。', 'Set up a text-to-speech model to use this feature.')
        : t(
            '暂时无法读取语音合成设置。',
            'Text-to-speech settings are temporarily unavailable.',
          )}{' '}
      <PlatformSettingsLink className="text-link">
        {t('语音合成设置', 'Text-to-speech settings')}
      </PlatformSettingsLink>
    </small>
  );
}

export function MaterialAudioActions({
  materialId,
  revisionId,
  canSynthesize,
  primarySynthesis = false,
  disabled,
  uploadBusy,
  onAttach,
  beforeSynthesize,
  onAudio,
  onBusyChange,
}: {
  materialId: string;
  revisionId?: string;
  canSynthesize: boolean;
  primarySynthesis?: boolean;
  disabled?: boolean;
  uploadBusy: boolean;
  onAttach: () => void;
  beforeSynthesize?: () => Promise<string>;
  onAudio: (detail: MaterialDetail) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const api = useApi();
  const t = useCopy();
  const status = useTtsStatus(canSynthesize);
  const active = useRef<AbortController>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => active.current?.abort(), [materialId]);

  async function synthesize() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    setMessage('');
    try {
      const target = beforeSynthesize ? await beforeSynthesize() : revisionId;
      controller.signal.throwIfAborted();
      const detail = await api.synthesizeMaterialAudio(
        materialId,
        { revisionId: target },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      onAudio(detail);
    } catch (reason) {
      if (controller.signal.aborted) setMessage('已取消语音合成。');
      else setError(reason instanceof Error ? reason.message : '语音合成失败，请重试。');
    } finally {
      active.current = null;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <div className="tts-actions">
      <div className="tts-actions__buttons">
        {canSynthesize ? (
          <button
            type="button"
            className={'button ' + (primarySynthesis ? 'button--primary' : 'button--outline')}
            disabled={disabled || uploadBusy || busy || status !== 'ready'}
            onClick={() => void synthesize()}
          >
            {busy ? <LoaderCircle className="spin" size={16} /> : <Volume2 size={16} />}
            {busy
              ? t('正在逐句合成音频…', 'Synthesizing sentences…')
              : t('AI 语音合成音频', 'Generate AI audio')}
          </button>
        ) : null}
        <button
          type="button"
          className="button button--outline"
          onClick={onAttach}
          disabled={disabled || uploadBusy || busy}
        >
          {uploadBusy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}
          {t('添加本地音频', 'Add local audio')}
        </button>
        {busy ? (
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => active.current?.abort()}
          >
            <X size={15} />
            {t('取消语音合成', 'Cancel synthesis')}
          </button>
        ) : null}
      </div>
      {canSynthesize ? <TtsSettingsHint status={status} /> : null}
      {message ? <small role="status">{t(message)}</small> : null}
      {error ? (
        <small role="alert" className="inline-error">
          {t(error)}
        </small>
      ) : null}
    </div>
  );
}

export function TtsPlaybackButton({
  label,
  request,
}: {
  label: string;
  request: (signal: AbortSignal) => Promise<Blob>;
}) {
  const t = useCopy();
  const status = useTtsStatus(true);
  const active = useRef<AbortController>(null);
  const playback = useRef<{ audio: HTMLAudioElement; url: string }>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function release() {
    if (!playback.current) return;
    playback.current.audio.pause();
    URL.revokeObjectURL(playback.current.url);
    playback.current = null;
  }

  useEffect(
    () => () => {
      active.current?.abort();
      release();
    },
    [],
  );

  async function play() {
    if (playing) {
      playback.current?.audio.pause();
      setPlaying(false);
      return;
    }
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setError('');
    try {
      if (!playback.current) {
        const blob = await request(controller.signal);
        controller.signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        playback.current = { audio, url };
        audio.addEventListener('ended', () => setPlaying(false));
      }
      const { audio } = playback.current;
      audio.currentTime = 0;
      await audio.play();
      if (!controller.signal.aborted) setPlaying(!audio.paused);
    } catch (reason) {
      if (!controller.signal.aborted) {
        release();
        setError(reason instanceof Error ? reason.message : '无法播放合成音频。');
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="tts-actions tts-actions--play">
      <button
        type="button"
        className="button button--outline button--small"
        disabled={loading || status !== 'ready'}
        onClick={() => void play()}
      >
        {loading ? (
          <LoaderCircle size={15} className="spin" />
        ) : playing ? (
          <Square size={15} />
        ) : (
          <Volume2 size={15} />
        )}
        {loading
          ? t('正在生成朗读…', 'Generating speech…')
          : playing
            ? t('停止朗读', 'Stop reading')
            : label}
      </button>
      <TtsSettingsHint status={status} />
      {error ? (
        <small className="inline-error" role="alert">
          {t(error)}
        </small>
      ) : null}
    </div>
  );
}
