import { StudioSummary } from './studio-summary';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  AudioLines,
  AudioWaveform,
  Captions,
  Clapperboard,
  Check,
  CircleMinus,
  Cpu,
  FileText,
  FolderOpen,
  HardDrive,
  Layers,
  LoaderCircle,
  Mic,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentId, ComponentView } from '@listening/contracts';
import { Link, useLocation } from 'react-router-dom';
import { useApi } from '../api/context';
import { formatBytes } from '../lib/progress-units';
import type { DesktopStorage } from '../platform/desktop';
import {
  DownloadSourceField,
  PythonIndexField,
  type LocalSpeechState,
} from '../features/transcript-workspace/local-speech-models';
import { TaskBanner } from '../features/transcript-workspace/task-banner';
import { useCopy } from '../i18n/context';
import { FfmpegSourceField, InferenceHardwarePanel } from './inference-hardware-panel';
import { CapabilityGate, useImportCapabilities } from './capability-gate';
import './runtime-components-panel.css';

const descriptions: Record<ComponentId, { name: string; use: string; icon: LucideIcon }> = {
  ffmpeg: {
    name: '媒体处理工具（FFmpeg / FFprobe）',
    use: '导入、转码、生成波形、切分音频和提取视频画面。',
    icon: AudioLines,
  },
  'yt-dlp': {
    name: '视频链接解析工具（yt-dlp）',
    use: '读取 YouTube、哔哩哔哩视频信息与字幕，下载媒体以供导入。',
    icon: Clapperboard,
  },
  'local-runtime': {
    name: '本地语音与字幕推理环境',
    use: '提供离线转写、对齐和字幕识别运行环境。各模型可按需下载。',
    icon: Cpu,
  },
  'subtitle-ocr': {
    name: '字幕 OCR 模型',
    use: '从视频画面识别中英文字幕。',
    icon: Captions,
  },
  'english-ctc': {
    name: '英文 CTC 对齐模型',
    use: '将已有英文文稿与录音对齐。',
    icon: AudioWaveform,
  },
  echogarden: {
    name: 'Echogarden DTW 备用对齐',
    use: '英文 CTC 不可用时提供备用对齐。需媒体处理工具。',
    icon: Layers,
  },
  'pdf-export': {
    name: 'PDF 讲义导出环境',
    use: '生成 PDF 讲义。DOCX 和讲义 ZIP 可直接使用。',
    icon: FileText,
  },
  'small.en': { name: 'Whisper small.en', use: '快速离线转写英文。', icon: Mic },
  'large-v3-turbo': {
    name: 'Whisper large-v3-turbo',
    use: '离线转写多语言与高难度英文。',
    icon: Mic,
  },
};

const sourceLabels: Record<ComponentView['source'], string> = {
  system: '系统已有',
  managed: '已安装',
  missing: '未安装',
};

const groups = [
  {
    name: '音视频基础工具',
    english: 'Audio and video tools',
    parent: 'ffmpeg',
    children: ['yt-dlp', 'echogarden'],
  },
  {
    name: '本地 AI 推理套件',
    english: 'Local AI toolkit',
    parent: 'local-runtime',
    children: ['small.en', 'large-v3-turbo', 'english-ctc', 'subtitle-ocr'],
  },
  { name: '文档导出扩展', english: 'Document export', parent: 'pdf-export', children: [] },
] as const satisfies readonly {
  name: string;
  english: string;
  parent: ComponentId;
  children: readonly ComponentId[];
}[];

export function RuntimeComponentsPanel({
  localSpeech,
  storage,
  extensionsBytes,
  openStorage,
}: {
  localSpeech: LocalSpeechState;
  storage?: DesktopStorage;
  extensionsBytes?: number | null;
  openStorage?: () => Promise<void>;
}) {
  const t = useCopy();
  const api = useApi();
  const location = useLocation();
  const { capabilities, refresh: refreshCapabilities } = useImportCapabilities();
  const selectedComponent = new URLSearchParams(location.search).get('component');
  const [components, setComponents] = useState<ComponentView[] | null>(null);
  const loaded = components !== null;
  const [tracked, setTracked] = useState<Partial<Record<ComponentId, string>>>({});
  const [finished, setFinished] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Partial<Record<ComponentId, boolean>>>({});
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    const next = await api.getComponents();
    setComponents(next);
    setTracked((list) => {
      const merged = { ...list };
      for (const component of next) if (component.jobId) merged[component.id] = component.jobId;
      return merged;
    });
  }, [api]);
  useEffect(() => {
    if (!loaded || !selectedComponent) return;
    const row = document.getElementById('runtime-component-' + selectedComponent);
    if (!row) return;
    const frame = requestAnimationFrame(() => {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded, selectedComponent, location.key]);

  const showError = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : '无法操作组件，请重试。');
  }, []);

  useEffect(() => {
    void refresh().catch(showError);
  }, [refresh, showError]);
  async function operate(id: ComponentId, operation: () => Promise<unknown>) {
    setBusy((previous) => ({ ...previous, [id]: true }));
    setError('');
    try {
      await operation();
      await refresh();
      refreshCapabilities();
    } catch (reason) {
      showError(reason);
    } finally {
      setBusy((previous) => ({ ...previous, [id]: false }));
    }
  }

  function install(id: ComponentId) {
    void operate(id, async () => {
      const next =
        id === 'local-runtime'
          ? await api.installLocalRuntime()
          : id === 'small.en' || id === 'large-v3-turbo'
            ? await api.downloadLocalSpeechModel(id)
            : await api.installComponent(id);
      setTracked((previous) => ({ ...previous, [id]: next.jobId }));
    });
  }

  const usageLabel =
    extensionsBytes === undefined
      ? t('正在统计占用…', 'Measuring disk usage…')
      : extensionsBytes === null
        ? t('无法读取磁盘占用', 'Disk usage unavailable')
        : t('已占用 {0}', '{0} used', [formatBytes(extensionsBytes)]);

  return (
    <>
      <div className="component-storage">
        {storage ? (
          <>
            <div className="component-storage__header">
              <div className="component-storage__path">
                <strong>{t('扩展与模型存放位置', 'Extensions and models folder')}</strong>
                <code>{storage.extensionsDir}</code>
              </div>
              <span className="component-storage__usage" role="status">
                <HardDrive size={15} aria-hidden="true" />
                {usageLabel}
              </span>
              <div className="component-storage__actions">
                <Link className="button button--outline button--small" to={{ hash: '#storage' }}>
                  {t('更改存放位置', 'Change folder')}
                </Link>
                <button
                  className="button button--quiet button--small"
                  type="button"
                  disabled={!openStorage}
                  onClick={() => void openStorage?.().catch(showError)}
                >
                  <FolderOpen size={15} />
                  {t('打开文件夹', 'Open folder')}
                </button>
              </div>
            </div>
            {!storage.extensionsLocked &&
            storage.extensionsDir
              .toLowerCase()
              .startsWith(storage.systemDrive.toLowerCase() + '\\') ? (
              <p>
                {t(
                  '当前位于系统盘 {0}。大模型可能占用数 GB，可在下载前换到其他磁盘。',
                  'This folder is on system drive {0}. Large models can use several GB. You can choose another drive before downloading.',
                  [storage.systemDrive],
                )}
              </p>
            ) : null}
          </>
        ) : null}
        <details className="settings-guide component-sources">
          <StudioSummary>
            {t('Python 包镜像源与模型下载源', 'Python package mirror and model source')}
          </StudioSummary>
          <PythonIndexField state={localSpeech} />
          <DownloadSourceField state={localSpeech} />
          {localSpeech.error ? <p role="alert">{t(localSpeech.error)}</p> : null}
        </details>
        <FfmpegSourceField
          stored={localSpeech.settings?.ffmpegSource}
          onSaved={() => void refresh().catch(showError)}
        />
      </div>
      <InferenceHardwarePanel onChange={() => void refresh().catch(showError)} />
      {error ? (
        <p className="notice notice--error" role="alert">
          {t(error)}{' '}
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => {
              setError('');
              void refresh().catch(showError);
            }}
          >
            {t('重新读取')}
          </button>
        </p>
      ) : null}
      {components === null && !error ? <p role="status">{t('正在检测本机组件…')}</p> : null}
      {capabilities ? (
        <details className="settings-guide runtime-capabilities">
          <StudioSummary>{t('功能依赖状态', 'Feature dependencies')}</StudioSummary>
          <div className="runtime-capabilities__grid">
            {capabilities.map((capability) => (
              <CapabilityGate key={capability.id} capability={capability} showReady />
            ))}
          </div>
        </details>
      ) : null}
      <div className="runtime-component-groups">
        {components
          ? groups.map((group) => (
              <section
                className="runtime-component-group"
                key={group.parent}
                {...(group.parent === 'local-runtime' ? { id: 'local-speech', tabIndex: -1 } : {})}
              >
                <h3>{t(group.name, group.english)}</h3>
                <ul className="runtime-components">
                  {renderRow(group.parent, undefined, group.children)}
                </ul>
              </section>
            ))
          : null}
      </div>
    </>
  );

  function renderRow(
    componentId: ComponentId,
    parentId?: ComponentId,
    children: readonly ComponentId[] = [],
  ): ReactNode {
    const component = components?.find((item) => item.id === componentId);
    if (!component) return null;
    const { id, jobId } = component;
    const whisper = id === 'small.en' || id === 'large-v3-turbo';
    const model = whisper ? localSpeech.settings?.models.find((item) => item.id === id) : undefined;
    const taskId = tracked[id] ?? jobId ?? model?.downloadJobId ?? undefined;
    const active = Boolean(taskId && !finished[taskId]);
    const runtime = id === 'local-runtime';
    const runtimeReady = localSpeech.settings?.runtime.configured === true;
    const source =
      model?.state === 'ready'
        ? 'managed'
        : runtime && runtimeReady && component.source === 'missing'
          ? 'system'
          : component.source;
    const runtimeMissing = runtime && source === 'missing';
    const parent =
      parentId && id !== 'yt-dlp' ? components?.find((item) => item.id === parentId) : undefined;
    const missingParent =
      parent?.source === 'missing' && !(parent.id === 'local-runtime' && runtimeReady)
        ? parent.id
        : null;
    const { icon: Icon, name, use } = descriptions[id];
    const StatusIcon = active ? LoaderCircle : source === 'missing' ? CircleMinus : Check;
    const downloadLabel = runtime
      ? t('安装本地运行环境', 'Install local runtime')
      : whisper
        ? t('下载模型', 'Download model')
        : t('下载并安装', 'Download and install');
    const installButton = !missingParent ? (
      <button
        type="button"
        className="button button--outline button--small"
        disabled={busy[id]}
        onClick={() => install(id)}
      >
        {downloadLabel}
      </button>
    ) : null;
    const taskBanner = taskId ? (
      <TaskBanner
        key={taskId}
        taskId={taskId}
        cancelLabel="取消安装"
        title={runtime ? downloadLabel : t('安装 {0}', 'Install {0}', [t(name)])}
        onSettled={() => {
          setFinished((previous) => ({ ...previous, [taskId]: true }));
          void refresh().catch(showError);
          refreshCapabilities();
          if (runtime || whisper) void localSpeech.refresh();
        }}
        onDismiss={() => setTracked((previous) => ({ ...previous, [id]: undefined }))}
        failureAction={installButton}
      />
    ) : null;
    return (
      <li
        className="runtime-component"
        key={id}
        id={'runtime-component-' + id}
        tabIndex={-1}
        data-model-id={whisper ? id : undefined}
      >
        <div className="runtime-component-heading">
          <span className="runtime-component-icon" aria-hidden="true">
            <Icon size={18} />
          </span>
          <div className="runtime-component-copy">
            <strong>{id === 'yt-dlp' ? t(name, 'Video link tool (yt-dlp)') : t(name)}</strong>
            <div className="muted">
              {id === 'yt-dlp'
                ? t(
                    use,
                    'Reads YouTube and Bilibili video metadata and subtitles, and downloads media for import.',
                  )
                : t(use)}
            </div>
            <div className="runtime-component-details">
              {component.downloadBytes && source === 'missing' ? (
                <span>
                  {t('下载约 {0}', 'About {0} to download', [formatBytes(component.downloadBytes)])}
                </span>
              ) : null}
              {component.installedBytes ? (
                <span>{t('占用 {0}', '{0} used', [formatBytes(component.installedBytes)])}</span>
              ) : null}
              {component.path && component.source !== 'missing' ? (
                <code data-tooltip={component.path}>{component.path}</code>
              ) : null}
              {component.installNotice ? <small>{t(component.installNotice)}</small> : null}
              {runtimeMissing && localSpeech.settings?.runtime.reason ? (
                <small>{t(localSpeech.settings.runtime.reason)}</small>
              ) : null}
              {runtime && runtimeReady ? (
                <small>{t('转写只在本机处理。', 'Transcription runs on this device.')}</small>
              ) : null}
            </div>
          </div>
          <div className="runtime-component-actions">
            <span
              className="runtime-component-status"
              data-source={source}
              data-active={active || undefined}
            >
              <StatusIcon size={13} aria-hidden="true" className={active ? 'spin' : undefined} />
              {t(
                active
                  ? '等待安装'
                  : model?.state === 'ready'
                    ? '已下载 · 可离线使用'
                    : sourceLabels[source],
              )}
            </span>
            {!active && source === 'missing' && !taskBanner ? (
              missingParent ? (
                <small
                  data-tooltip={t('需要先安装 {0}', 'Requires {0}', [
                    t(descriptions[missingParent].name),
                  ])}
                >
                  {t('先安装上方依赖', 'Install parent dependency first')}
                </small>
              ) : (
                installButton
              )
            ) : null}
            {!active && (component.removable || model?.state === 'ready') ? (
              <button
                type="button"
                className="button button--quiet button--small"
                disabled={busy[id]}
                onClick={() =>
                  void operate(
                    id,
                    whisper ? () => localSpeech.remove(id) : () => api.removeComponent(id),
                  )
                }
              >
                {whisper ? t('删除模型', 'Delete model') : t('清理组件', 'Remove component')}
              </button>
            ) : null}
          </div>
        </div>
        {taskBanner}
        {children.length ? (
          <ul className="runtime-component-children">
            {children.map((child) => renderRow(child, id))}
          </ul>
        ) : null}
      </li>
    );
  }
}
