import { StudioSelect, StudioOption } from './studio-select';
import { StudioSummary } from './studio-summary';
import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CircleAlert,
  CircleMinus,
  Cpu,
  Gauge,
  HardDrive,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';
import {
  INFERENCE_DEVICES,
  INFERENCE_PROFILES,
  SPEECH_INFERENCE_DEVICES,
  FFMPEG_SOURCES,
  type InferencePreferences,
  type InferenceProfile,
  type InferenceRuntimeSettingsView,
  type LocalHardwareRecommendation,
  type LocalInferenceSettings,
} from '@listening/contracts';
import {
  profileLabels,
  runtimeRequirements,
  verdictLabels,
} from '../../../desktop/bootstrap/hardware-rules.mjs';
import { useApi } from '../api/context';
import { useLanguage } from '../i18n/context';
import { formatBytes } from '../lib/progress-units';
import { TaskBanner } from '../features/transcript-workspace/task-banner';
import './inference-hardware-panel.css';

export function FfmpegSourceField({ stored, onSaved }: { stored?: string; onSaved: () => void }) {
  const { t } = useLanguage();
  const api = useApi();
  const [value, setValue] = useState('auto');
  const [custom, setCustom] = useState('');
  const [saved, setSaved] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!stored) return;
    setSaved(stored);
    setValue(FFMPEG_SOURCES.some((id) => id === stored) ? stored : 'custom');
    setCustom(FFMPEG_SOURCES.some((id) => id === stored) ? '' : stored);
  }, [stored]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const result = await api.setFfmpegSource(value === 'custom' ? custom.trim() : value);
      setSaved(result.ffmpegSource);
      onSaved();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const candidate = value === 'custom' ? custom.trim() : value;
  return (
    <form className="inference-source" onSubmit={(event) => void save(event)}>
      <label htmlFor="ffmpeg-source">
        {t('FFmpeg 下载源 / 镜像', 'FFmpeg download source / mirror')}
      </label>
      <div className="inference-controls">
        <StudioSelect
          id="ffmpeg-source"
          value={value}
          onValueChange={(selectedValue) => setValue(selectedValue)}
        >
          <StudioOption value="auto">
            {t(
              '自动优选（国内镜像优先，失败自动回退官方源）',
              'Auto (China mirror first, official fallback)',
            )}
          </StudioOption>
          <StudioOption value="npmmirror">
            {t(
              'npmmirror 国内镜像（FFmpeg 6.1.1，约 59 MB）',
              'npmmirror China mirror (FFmpeg 6.1.1, ~59 MB)',
            )}
          </StudioOption>
          <StudioOption value="gyan">
            {t('gyan.dev 官方构建（约 110 MB）', 'gyan.dev build (~110 MB)')}
          </StudioOption>
          <StudioOption value="custom">{t('自定义 HTTPS 地址', 'Custom HTTPS URL')}</StudioOption>
        </StudioSelect>
        {value === 'custom' ? (
          <input
            type="url"
            required
            placeholder="https://…"
            aria-label={t('自定义 FFmpeg HTTPS 地址', 'Custom FFmpeg HTTPS URL')}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
        ) : null}
        <button
          type="submit"
          className="button button--outline button--small"
          disabled={busy || !candidate || candidate === saved}
        >
          {t('保存下载源', 'Save download source')}
        </button>
      </div>
      {error ? (
        <p role="alert">
          {t(
            '无法保存 FFmpeg 下载源，请检查地址。',
            'Could not save the FFmpeg download source. Check the URL.',
          )}
        </p>
      ) : null}
    </form>
  );
}

const automatic = { speech: 'auto', alignment: 'auto', ocr: 'auto' } satisfies InferencePreferences;
const englishName = (name: string) =>
  name.replace(/[\p{Script=Han}\u3001-\u3002\uFF01-\uFF1F]+/gu, '').trim();

export function InferenceHardwarePanel({ onChange }: { onChange: () => void }) {
  const { t, locale } = useLanguage();
  const api = useApi();
  const [hardware, setHardware] = useState<LocalHardwareRecommendation | null>(null);
  const [view, setView] = useState<InferenceRuntimeSettingsView | null>(null);
  const [saving, setSaving] = useState<LocalInferenceSettings | null>(null);
  const [pending, setPending] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [jobs, setJobs] = useState<Record<string, string>>({});
  const update = useCallback(async () => {
    setView(await api.getInferenceRuntimes());
  }, [api]);
  const probe = useCallback(
    async (refresh = false) => {
      setPending(true);
      try {
        setHardware(await api.getInferenceHardware(refresh));
      } finally {
        setPending(false);
      }
    },
    [api],
  );
  useEffect(() => {
    void probe().catch(() => setError(true));
    void update().catch(() => setError(true));
  }, [probe, update]);
  const settings = saving ?? view;
  const selected = settings?.selectedProfiles ?? [];
  const executionPreference = settings?.executionPreference ?? 'auto';
  const preferences = executionPreference === 'auto' ? automatic : executionPreference;
  const visibleName = (name: string) => (locale === 'en' ? englishName(name) || 'Device' : name);
  const gib = (value: number | null | undefined) =>
    value === null || value === undefined
      ? t('未知', 'Unknown')
      : new Intl.NumberFormat(locale, {
          maximumFractionDigits: 1,
          minimumFractionDigits: 1,
        }).format(value) + ' GiB';
  const StatusIcon =
    hardware?.overallVerdict === 'not_recommended' ||
    hardware?.overallVerdict === 'lightweight_only'
      ? CircleAlert
      : Check;
  const stateLabel = (status: 'ready' | 'missing' | 'driver_issue') =>
    status === 'ready'
      ? t('就绪', 'Ready')
      : status === 'missing'
        ? t('未连接', 'Not present')
        : t('驱动异常', 'Driver issue');
  const deviceNames = {
    auto: t('自动', 'Automatic'),
    cpu: 'CPU',
    'openvino-npu': 'OpenVINO NPU',
    'openvino-gpu': 'OpenVINO GPU',
    directml: 'DirectML',
    vulkan: 'Vulkan',
    cuda: 'CUDA',
  };
  async function operate(action: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try {
      await action();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  async function save(next: LocalInferenceSettings) {
    setSaving(next);
    try {
      const saved = await api.saveInferenceSettings(next);
      setView((value) => (value ? { ...value, ...saved } : value));
    } finally {
      setSaving(null);
    }
  }
  const eligible = selected.filter(
    (id) =>
      hardware?.profiles.find((profile) => profile.id === id)?.supported &&
      view?.slots.find((slot) => slot.id === id)?.state === 'missing',
  );
  const track = (key: string, id: string) => setJobs((current) => ({ ...current, [key]: id }));
  const settle = (key: string) => {
    setJobs((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    void update().catch(() => setError(true));
    onChange();
  };
  return (
    <section className="inference-hardware" aria-labelledby="inference-hardware-title">
      <header className="inference-header">
        <h3 id="inference-hardware-title">
          <Gauge size={19} aria-hidden="true" />
          {t('硬件检测与部署建议', 'Hardware and deployment recommendations')}
        </h3>
        <button
          type="button"
          className="button button--quiet button--small"
          disabled={pending}
          onClick={() => {
            setError(false);
            void probe(true).catch(() => setError(true));
          }}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {t('重新检测', 'Detect again')}
        </button>
      </header>
      {pending && !hardware ? (
        <p role="status">{t('正在检测 CPU、显卡和 NPU…', 'Detecting CPU, graphics and NPU…')}</p>
      ) : null}
      {error ? (
        <p className="notice notice--error" role="alert">
          {t(
            '无法读取硬件或更新扩展设置，请重试。',
            'Could not read hardware or update extension settings. Try again.',
          )}
        </p>
      ) : null}
      {hardware ? (
        <>
          <div className="inference-verdict" data-verdict={hardware.overallVerdict}>
            <strong>
              <StatusIcon size={17} aria-hidden="true" />
              {verdictLabels[hardware.overallVerdict][locale]}
            </strong>
            <span>{hardware.explanation[locale]}</span>
          </div>
          <div className="inference-inventory">
            <div>
              <strong>
                <Cpu size={15} aria-hidden="true" />
                {visibleName(hardware.cpu.name)}
              </strong>
              <small>
                {t('{0} 核 / {1} 线程', '{0} cores / {1} threads', [
                  hardware.cpu.cores ?? '—',
                  hardware.cpu.threads,
                ])}{' '}
                · {hardware.cpu.avx2 ? 'AVX2' : t('AVX2 未确认', 'AVX2 unconfirmed')}
              </small>
            </div>
            <div>
              <strong>
                <HardDrive size={15} aria-hidden="true" />
                {t('内存与扩展盘', 'RAM and extensions drive')}
              </strong>
              <small>
                {t('内存 {0}，可用 {1}', 'RAM {0}, {1} free', [
                  gib(hardware.ram.totalGiB),
                  gib(hardware.ram.freeGiB),
                ])}
                {' · '}
                {t('磁盘可用 {0}', 'Disk {0} free', [gib(hardware.disk.freeGiB)])}
              </small>
            </div>
            <div>
              <strong>{t('显卡与 NPU', 'Graphics and NPU')}</strong>
              <ul>
                {hardware.gpus.map((gpu) => (
                  <li key={gpu.name}>
                    {visibleName(gpu.name)}
                    {' · '}
                    {gpu.vramBytes ? gib(gpu.vramBytes / 1024 ** 3) : stateLabel(gpu.status)}
                    {gpu.architecture ? ' · ' + gpu.architecture : ''}
                  </li>
                ))}
                {hardware.npus.map((npu) => (
                  <li key={npu.name}>
                    {visibleName(npu.name)}
                    {' · '}
                    {stateLabel(npu.status)}
                  </li>
                ))}
                {!hardware.gpus.length && !hardware.npus.length ? (
                  <li>{t('未检测到加速器', 'No accelerator detected')}</li>
                ) : null}
              </ul>
            </div>
          </div>
          {hardware.recommendedModels.length ? (
            <p className="inference-models-label">
              {t('推荐模型', 'Recommended models')}
              {' · '}
              <strong>{hardware.recommendedModels.join(' / ')}</strong>
            </p>
          ) : null}
        </>
      ) : null}
      <h4>{t('多设备运行环境', 'Multi-device runtimes')}</h4>
      <div className="inference-slots">
        {INFERENCE_PROFILES.map((id) => {
          const profile = hardware?.profiles.find((item) => item.id === id);
          const slot = view?.slots.find((item) => item.id === id);
          const job = jobs[id] ?? slot?.jobId;
          const label = profileLabels[id][locale];
          const status =
            slot?.state === 'ready'
              ? t('已安装', 'Installed')
              : job
                ? t('正在安装', 'Installing')
                : profile?.recommended
                  ? t('推荐', 'Recommended')
                  : profile?.supported
                    ? t('可用', 'Available')
                    : profile?.status === 'unsupported'
                      ? t('平台不支持', 'Unsupported platform')
                      : hardware
                        ? t('未检测到', 'Not detected')
                        : t('等待检测', 'Detecting');
          const Icon = job
            ? LoaderCircle
            : slot?.state === 'ready' || profile?.supported
              ? Check
              : CircleMinus;
          const format =
            id === 'openvino' ? 'openvino-ir' : id === 'directml' ? 'ggml-vulkan' : undefined;
          return (
            <article className="inference-slot" key={id}>
              <div className="inference-slot-heading">
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    disabled={busy || !view || !(profile?.supported || slot?.state === 'ready')}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...selected, id]
                        : selected.filter((value) => value !== id);
                      void operate(() =>
                        save({
                          selectedProfiles: next,
                          executionPreference,
                        }),
                      );
                    }}
                  />{' '}
                  <strong>{label}</strong>
                </label>
                <span
                  className="inference-badge"
                  data-ready={Boolean(profile?.supported || slot?.state === 'ready')}
                >
                  <Icon size={13} aria-hidden="true" />
                  {status}
                </span>
              </div>
              {profile?.targetDevices.length ? (
                <small>{profile.targetDevices.map(visibleName).join(' · ')}</small>
              ) : profile ? (
                <small>{profile.reason[locale]}</small>
              ) : null}
              {slot?.path ? <code>{visibleName(slot.path)}</code> : null}
              <small>
                {slot?.installedBytes
                  ? t('{0} 已占用', '{0} installed', [formatBytes(slot.installedBytes)])
                  : profile
                    ? t('约 {0} 下载', '~{0} download', [
                        formatBytes(profile.estimatedDownloadBytes),
                      ])
                    : null}
                {slot?.legacy ? ' · ' + t('兼容旧版环境', 'Legacy runtime') : ''}
              </small>
              {slot?.removable ? (
                <button
                  type="button"
                  className="button button--quiet button--small"
                  disabled={busy || Boolean(job)}
                  aria-label={t('卸载 {0}', 'Uninstall {0}', [label])}
                  onClick={() =>
                    void operate(async () => {
                      await api.removeInferenceRuntime(id);
                      await update();
                      onChange();
                    })
                  }
                >
                  {t('卸载', 'Uninstall')}
                </button>
              ) : null}
              {job ? <TaskBanner title={label} taskId={job} onSettled={() => settle(id)} /> : null}
              {format && slot?.state === 'ready' ? (
                <details className="inference-formats">
                  <StudioSummary>
                    {format === 'openvino-ir' ? 'Whisper OpenVINO IR' : 'Whisper Vulkan GGML'}
                  </StudioSummary>
                  {view?.models
                    .filter((model) => model.format === format)
                    .map((model) => {
                      const key = format + model.modelId;
                      const modelJob = jobs[key] ?? model.jobId;
                      return (
                        <div key={key}>
                          <span>
                            {model.modelId} · {formatBytes(model.sizeBytes)}
                          </span>
                          {modelJob ? (
                            <TaskBanner
                              title={model.modelId}
                              taskId={modelJob}
                              onSettled={() => settle(key)}
                            />
                          ) : model.ready ? (
                            <span>
                              <Check size={13} aria-hidden="true" /> {t('已下载', 'Downloaded')}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="button button--outline button--small"
                              disabled={busy}
                              onClick={() =>
                                void operate(async () =>
                                  track(
                                    key,
                                    (await api.installAcceleratedSpeechModel(model.modelId, format))
                                      .jobId,
                                  ),
                                )
                              }
                            >
                              {t('下载', 'Download')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                </details>
              ) : null}
            </article>
          );
        })}
      </div>
      <div className="inference-controls">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={busy || !eligible.length}
          onClick={() =>
            void operate(async () => {
              for (const id of eligible) track(id, (await api.installInferenceRuntime(id)).jobId);
              await update();
            })
          }
        >
          {t('安装所选运行环境', 'Install selected runtimes')}
        </button>
        {view?.slots.some((slot) => slot.id !== 'cpu' && slot.state === 'ready') &&
        !view.acceleratorCtcReady ? (
          jobs.ctc ? (
            <TaskBanner
              title={t('加速 CTC 模型', 'Accelerated CTC model')}
              taskId={jobs.ctc}
              onSettled={() => settle('ctc')}
            />
          ) : (
            <button
              type="button"
              className="button button--outline button--small"
              disabled={busy}
              onClick={() =>
                void operate(async () =>
                  track('ctc', (await api.installComponent('english-ctc')).jobId),
                )
              }
            >
              {t('下载加速 CTC 模型', 'Download accelerated CTC model')}
            </button>
          )
        ) : null}
      </div>
      <details className="inference-guide" open>
        <StudioSummary>{t('推荐配置参考', 'Recommended hardware requirements')}</StudioSummary>
        <div
          className="inference-reference"
          role="table"
          aria-label={t('推荐配置参考', 'Recommended hardware requirements')}
        >
          {INFERENCE_PROFILES.map((id) => (
            <div className="inference-reference-row" role="row" key={id}>
              <strong role="rowheader">{profileLabels[id][locale]}</strong>
              <div role="cell">
                {runtimeRequirements[id][locale]}
                {hardware?.profiles.find((profile) => profile.id === id)?.caveat ? (
                  <small>
                    {hardware.profiles.find((profile) => profile.id === id)?.caveat?.[locale]}
                  </small>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </details>
      <fieldset className="inference-routing" disabled={busy || !view}>
        <legend>{t('推理设备偏好', 'Inference device preferences')}</legend>
        {(
          [
            ['speech', t('语音转写', 'Speech')],
            ['alignment', t('英文对齐', 'Alignment')],
            ['ocr', 'OCR'],
          ] as const
        ).map(([workload, label]) => (
          <label key={workload}>
            {label}
            <StudioSelect
              value={preferences[workload]}
              onValueChange={(selectedValue) => {
                const next = {
                  ...preferences,
                  [workload]: selectedValue,
                } as InferencePreferences;
                void operate(() =>
                  save({
                    selectedProfiles: selected,
                    executionPreference: Object.values(next).every((value) => value === 'auto')
                      ? 'auto'
                      : next,
                  }),
                );
              }}
            >
              {(workload === 'speech' ? SPEECH_INFERENCE_DEVICES : INFERENCE_DEVICES).map((id) => (
                <StudioOption value={id} key={id}>
                  {id === 'directml' && workload === 'speech'
                    ? 'DirectML / Vulkan'
                    : deviceNames[id]}
                </StudioOption>
              ))}
            </StudioSelect>
          </label>
        ))}
      </fieldset>
    </section>
  );
}
