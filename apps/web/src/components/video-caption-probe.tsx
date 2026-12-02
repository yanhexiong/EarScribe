import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { ExternalLink as PlatformExternalLink } from '../platform/links';
import { useEffect, useRef, useState } from 'react';
import type { VideoCaptionProbeResult } from '@listening/contracts';
import { processingRequest } from '../api/processing';
import './audio-regions.css';

export function VideoCaptionProbe({
  url,
  language = 'en',
  onResult,
}: {
  url: string;
  language?: string;
  onResult?: (result: VideoCaptionProbeResult) => void;
}) {
  const t = useCopy();
  const [result, setResult] = useState<VideoCaptionProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    pending.current?.abort();
    pending.current = null;
    setResult(null);
    setError('');
    setBusy(false);
    setStartedAt(null);
    setElapsed(0);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [url, language]);

  useEffect(() => {
    if (!busy || startedAt === null) return;
    const updateElapsed = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [busy, startedAt]);

  async function inspect() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStartedAt(Date.now());
    setElapsed(0);
    setError('');
    setResult(null);
    try {
      const next = await processingRequest<VideoCaptionProbeResult>('/imports/video-captions', {
        method: 'POST',
        body: JSON.stringify({ url: url.trim(), language }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResult(next);
        onResult?.(next);
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : '字幕检查失败');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
        setStartedAt(null);
        setElapsed(0);
      }
    }
  }

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setStartedAt(null);
    setElapsed(0);
    setError('视频字幕检查已取消。');
  }
  return (
    <section className="video-caption-probe" aria-label={t('视频字幕检查')}>
      <p>{t('B 站支持人工字幕与 AI 字幕（如 ai-en），优先选择所选语言的人工字幕。')}</p>
      <button
        type="button"
        className="button button--outline button--small"
        disabled={busy || !url.trim()}
        onClick={() => void inspect()}
      >
        {busy ? t('正在查询平台字幕…') : t('检查视频字幕')}
      </button>
      {busy ? (
        <div className="video-caption-probe__wait" role="status">
          <span>{t('正在检查，已等待 {0} 秒。', undefined, [elapsed])}</span>
          <button type="button" className="button button--quiet button--small" onClick={cancel}>
            {t('取消检查')}
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="inline-error">
          {t(error)}
        </p>
      ) : null}
      {result ? (
        <div role="status">
          <p>{t(result.diagnostic)}</p>
          {result.status !== 'discovered' ? (
            <p className="video-caption-probe__ocr-hint">
              {t(
                '没有可用的平台字幕时，如果字幕已渲染在视频画面里（如官方双语节目），可以照常导入，再在材料制作第一阶段用“画面字幕 · 逐帧识别”获取原文和断句。',
              )}
            </p>
          ) : null}
          {result.inventory.length ? (
            <ul>
              {result.inventory.map((track, index) => (
                <li key={index}>
                  {t('{0}（{1}） · ', '{0} ({1}) · ', [track.language, track.trackLanguage])}
                  {track.kind === 'automatic' ? t('自动字幕') : t('人工字幕')} ·{' '}
                  {track.formats.join(' / ')}
                  {!track.usable ? t(' · 格式暂不支持') : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <details>
        <StudioSummary>{t('从沉浸式翻译补充字幕')}</StudioSummary>
        <p>
          {t(
            '先在 B 站播放器开启 CC 字幕，再启用沉浸式翻译。若浏览器版本和站点提供字幕下载，可导出原文 SRT / VTT，在材料详情的“补充原文／导入字幕”上传或粘贴；时间戳会保留。请选择英文原文，双语译文需先校对。',
          )}
        </p>
        <p>
          {t(
            '此方式通过字幕文件衔接。浏览器登录权限与服务端提取权限可能不同，未能获取字幕时仍可先导入音频。',
          )}
        </p>
        <PlatformExternalLink href="https://immersivetranslate.com/zh-Hans/docs/faq/">
          {t('沉浸式翻译官方使用说明')}
        </PlatformExternalLink>
      </details>
    </section>
  );
}
