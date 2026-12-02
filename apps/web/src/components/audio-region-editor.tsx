import { StudioSelect, StudioOption } from './studio-select';
import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AudioRegion, AudioRegionAnalysisReport } from '@listening/contracts';
import { processingRequest } from '../api/processing';
import { useApi } from '../api/context';
import { ComponentDependency, useMediaTools } from './component-dependencies';
import { StudioAudio } from './studio-audio';
import './audio-regions.css';
import {
  AudioProcessingFields,
  defaultAudioProcessingConfig,
  processingOptionsError,
  useMaterialProcessingOptions,
} from './material-processing-options';

export function AudioRegionEditor({
  materialId,
  mediaId,
  durationMs,
}: {
  materialId: string;
  mediaId: string;
  durationMs: number;
}) {
  const t = useCopy();
  const api = useApi();
  const mediaAvailable = useMediaTools();
  const navigate = useNavigate();
  const [report, setReport] = useState<AudioRegionAnalysisReport | null>(null);
  const [regions, setRegions] = useState<AudioRegion[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const processing = useMaterialProcessingOptions(materialId, undefined, open);
  const processingError = processing.value ? processingOptionsError(processing.value) : null;
  const audio = useRef<HTMLAudioElement>(null);
  const previewEnd = useRef<number | null>(null);
  useEffect(() => {
    const player = audio.current;
    return () => {
      if (!player) return;
      player.pause();
      player.removeAttribute('src');
      player.load();
    };
  }, [open, mediaId]);
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false);
    void processingRequest<AudioRegionAnalysisReport | null>(
      `/media/${encodeURIComponent(mediaId)}/regions`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setReport(value);
          setRegions(value?.regions ?? []);
          setLoaded(true);
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason.message);
      });
    return () => controller.abort();
  }, [mediaId]);
  function update(id: string, patch: Partial<AudioRegion>) {
    setNotice('');
    setRegions((all) => all.map((r) => (r.id === id ? { ...r, ...patch, origin: 'user' } : r)));
  }
  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await processingRequest<AudioRegionAnalysisReport>(
        `/media/${encodeURIComponent(mediaId)}/regions`,
        {
          method: 'PUT',
          body: JSON.stringify({ expectedVersion: report?.version ?? 0, regions }),
        },
      );
      setReport(next);
      setRegions(next.regions);
      setNotice('播放区间已保存。听写和复习将按这些区间播放，完整原音频可随时回听。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }
  async function analyze() {
    const settingsError = processingOptionsError(processing.value);
    if (settingsError) {
      setError(settingsError);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const task = await processingRequest<{ jobId: string }>(
        `/materials/${materialId}/analyze-audio`,
        { method: 'POST', body: JSON.stringify({ processingOptions: processing.value }) },
      );
      navigate('/jobs?task=' + task.jobId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法检测音频');
    } finally {
      setBusy(false);
    }
  }
  async function preview(region: AudioRegion) {
    if (!audio.current) return;
    previewEnd.current = region.endMs;
    audio.current.currentTime = region.startMs / 1000;
    try {
      await audio.current.play();
    } catch {
      setError('无法试听这个区间，请检查时间和音频。');
    }
  }
  return (
    <details
      className="audio-region-editor panel"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <StudioSummary>{t('长静音与旁白 · {0} 个区间', undefined, [regions.length])}</StudioSummary>
      <p>
        {t(
          '学习时可自动跳过长静音和已标记的旁白。原始录音与句子时间戳保持完整，试听按钮会播放选中区间。保留区间优先于重叠的跳过区间。',
        )}
      </p>
      <p>
        {t(
          '这里只控制连续播放。单句回听仍能听到该句；不参与听写的旁白，请在材料编辑器中将对应原文片段排除。',
        )}
      </p>
      <p>{t('在这里设置本材料的静音检测参数。重新检测会更新自动结果并保留人工调整。')}</p>
      {processing.value ? (
        <AudioProcessingFields
          value={processing.value.audio ?? defaultAudioProcessingConfig}
          onChange={(audio) => processing.setValue({ ...processing.value!, audio })}
          disabled={busy}
        />
      ) : processing.error ? (
        <p role="alert">
          {t(processing.error)}{' '}
          <button className="text-link" onClick={processing.retry}>
            {t('重试读取设置')}
          </button>
        </p>
      ) : (
        <p>{t('正在读取检测设置…')}</p>
      )}
      {processingError ? <p role="alert">{t(processingError)}</p> : null}
      {error ? (
        <p role="alert" className="inline-error">
          {t(error)}
        </p>
      ) : null}
      {notice ? <p role="status">{t(notice)}</p> : null}
      {mediaAvailable === false ? (
        <ComponentDependency>{t('自动检测长静音需要媒体处理工具（FFmpeg）。')}</ComponentDependency>
      ) : null}
      <div className="audio-region-actions">
        <button
          className="button button--outline button--small"
          type="button"
          disabled={
            busy ||
            mediaAvailable === false ||
            !loaded ||
            !processing.value ||
            Boolean(processingError) ||
            !(processing.value.audio ?? defaultAudioProcessingConfig).enabled
          }
          onClick={() => void analyze()}
        >
          {t('检测长静音')}
        </button>
        <button
          className="button button--outline button--small"
          type="button"
          disabled={busy || !loaded}
          onClick={() =>
            setRegions((all) => [
              ...all,
              {
                id: crypto.randomUUID(),
                startMs: 0,
                endMs: Math.min(durationMs, 3000),
                kind: 'narration',
                action: 'skip',
                origin: 'user',
                label: null,
              },
            ])
          }
        >
          {t('添加旁白／自定义区间')}
        </button>
      </div>
      {loaded && !regions.length ? (
        <p>{t('尚无标记区间。可以检测静音，也可手动添加有声音的旁白片段。')}</p>
      ) : null}
      <div className="audio-region-list">
        {regions.map((region, index) => (
          <fieldset className="audio-region-row" key={region.id} disabled={busy}>
            <legend>
              {t('区间 ')}
              {index + 1} · {region.origin === 'detected' ? t('静音检测') : t('人工设置')}
            </legend>
            <label>
              {t('起点（秒）')}
              <input
                aria-label={t('区间 {0} 起点', undefined, [index + 1])}
                type="number"
                min={0}
                max={durationMs / 1000}
                step={0.1}
                value={region.startMs / 1000}
                onChange={(e) =>
                  update(region.id, { startMs: Math.round(Number(e.target.value) * 1000) })
                }
              />
            </label>
            <label>
              {t('终点（秒）')}
              <input
                aria-label={t('区间 {0} 终点', undefined, [index + 1])}
                type="number"
                min={0}
                max={durationMs / 1000}
                step={0.1}
                value={region.endMs / 1000}
                onChange={(e) =>
                  update(region.id, { endMs: Math.round(Number(e.target.value) * 1000) })
                }
              />
            </label>
            <label>
              {t('类型')}
              <StudioSelect
                aria-label={t('区间 {0} 类型', undefined, [index + 1])}
                value={region.kind}
                onValueChange={(selectedValue) =>
                  update(region.id, { kind: selectedValue as AudioRegion['kind'] })
                }
              >
                <StudioOption value="silence">{t('静音')}</StudioOption>
                <StudioOption value="narration">{t('旁白')}</StudioOption>
                <StudioOption value="manual">{t('其他片段')}</StudioOption>
              </StudioSelect>
            </label>
            <label>
              {t('学习时')}
              <StudioSelect
                aria-label={t('区间 {0} 播放方式', undefined, [index + 1])}
                value={region.action}
                onValueChange={(selectedValue) =>
                  update(region.id, { action: selectedValue as AudioRegion['action'] })
                }
              >
                <StudioOption value="skip">{t('不自动播放')}</StudioOption>
                <StudioOption value="keep">{t('保留播放')}</StudioOption>
              </StudioSelect>
            </label>
            <label className="audio-region-label">
              {t('备注')}
              <input
                aria-label={t('区间 {0} 备注', undefined, [index + 1])}
                value={region.label ?? ''}
                maxLength={200}
                onChange={(e) => update(region.id, { label: e.target.value || null })}
                placeholder={t('例如：节目间隔、片尾旁白')}
              />
            </label>
            <div className="audio-region-actions">
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => void preview(region)}
              >
                {t('试听区间 ')}
                {index + 1}
              </button>
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => setRegions((all) => all.filter((r) => r.id !== region.id))}
              >
                {t('删除区间 ')}
                {index + 1}
              </button>
            </div>
          </fieldset>
        ))}
      </div>
      {open ? (
        <StudioAudio
          ref={audio}
          preload="metadata"
          src={api.getMediaUrl(mediaId)}
          aria-label={t('区间原音频试听')}
          onTimeUpdate={(e) => {
            if (
              previewEnd.current !== null &&
              e.currentTarget.currentTime * 1000 >= previewEnd.current
            ) {
              e.currentTarget.pause();
              previewEnd.current = null;
            }
          }}
        />
      ) : null}
      <button
        type="button"
        className="button button--primary button--small"
        disabled={busy || !loaded}
        onClick={() => void save()}
      >
        {t('保存播放区间')}
      </button>
    </details>
  );
}
