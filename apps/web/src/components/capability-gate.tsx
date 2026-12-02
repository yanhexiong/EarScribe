import type {
  ImportCapabilityDependency,
  ImportCapabilityId,
  ImportCapabilityView,
} from '@listening/contracts';
import { ArrowDownToLine, ChevronRight, CircleAlert, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { defaultTransport } from '../api/connection';
import { useApi } from '../api/context';
import { useCopy } from '../i18n/context';
import { formatBytes } from '../lib/progress-units';
import './capability-gate.css';

const englishTitles: Record<string, string> = {
  'video-import': 'Video import',
  'local-media': 'Local media processing',
  'subtitle-ocr': 'Subtitle OCR',
  'local-asr': 'Local transcription',
  'english-ctc': 'English CTC alignment',
  'document-extraction': 'PDF and EPUB extraction',
  'document-ocr': 'Document OCR',
  'document-export': 'Document export',
  ffmpeg: 'FFmpeg / FFprobe',
  'yt-dlp': 'yt-dlp',
  'local-runtime': 'Local inference runtime',
  'subtitle-ocr-model': 'Subtitle OCR model',
  'english-ctc-model': 'English CTC model',
  'builtin-document': 'Built-in PDF text and EPUB parsers',
  mineru: 'MinerU document parsing',
  'pdf-export': 'PDF export component',
};

const statusLabels: Record<ImportCapabilityDependency['status'], [string, string]> = {
  ready: ['就绪', 'Ready'],
  missing: ['未安装', 'Missing'],
  installing: ['安装中', 'Installing'],
  configuration_required: ['待配置', 'Configuration required'],
};

const englishNotices: Record<string, string> = {
  '安装前请先安装 uv 或 Python 3.10 以上版本。': 'Install uv or Python 3.10 or later first.',
  '请先安装本地语音与字幕推理环境。': 'Install the local inference runtime first.',
  '请使用系统包管理器安装 FFmpeg 和 FFprobe。':
    'Install FFmpeg and FFprobe using your system package manager.',
};

const dependencyPurpose: Partial<Record<string, readonly [string, string]>> = {
  ffmpeg: [
    '读取音轨并提取画面，Windows 支持国内镜像。',
    'Reads audio and extracts frames. A China mirror is available on Windows.',
  ],
  'yt-dlp': [
    '读取平台媒体和字幕，使用官方发布地址及下载代理。',
    'Reads platform media and captions using the official release and download proxy.',
  ],
  'local-runtime': [
    '在设备上运行识别。扩展设置中有本机硬件建议。',
    'Runs recognition locally. Extensions shows recommendations for this device.',
  ],
  'subtitle-ocr': [
    '识别视频画面中的中英文，通过 ModelScope 下载。',
    'Recognizes English and Chinese on-screen text. Downloads from ModelScope.',
  ],
  'english-ctc': ['把英语单词准确定位到音频。', 'Locates English words in the audio.'],
  'small.en': ['适用于英文语音的本地 Whisper 模型。', 'Local Whisper model for English speech.'],
  'large-v3-turbo': [
    '支持多语言的本地 Whisper 模型。',
    'Local Whisper model for multiple languages.',
  ],
  mineru: ['从扫描文档和图片提取原文。', 'Extracts transcripts from scanned documents and images.'],
  'pdf-export': ['生成可打印的 PDF 讲义。', 'Builds printable PDF handouts.'],
};

let pending:
  { transport: typeof defaultTransport; request: Promise<ImportCapabilityView[]> } | undefined;

export function loadImportCapabilities() {
  if (pending?.transport === defaultTransport) return pending.request;
  const request = defaultTransport.request<ImportCapabilityView[]>('/components/capabilities');
  pending = { transport: defaultTransport, request };
  const clear = () => {
    if (pending?.request === request) pending = undefined;
  };
  void request.then(clear, clear);
  return request;
}

export function useImportCapabilities() {
  useApi();
  const transport = defaultTransport;
  const [state, setState] = useState<{
    transport: typeof transport;
    views: ImportCapabilityView[];
  }>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((previous) => previous + 1), []);
  useEffect(() => {
    let active = true;
    void loadImportCapabilities().then(
      (views) => {
        if (active) setState({ transport, views });
      },
      () => {
        if (active) setState(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [transport, revision]);
  return {
    capabilities: state?.transport === transport ? state.views : undefined,
    refresh,
  };
}

export function useImportCapability(id: ImportCapabilityId) {
  const { capabilities } = useImportCapabilities();
  return capabilities?.find((view) => view.id === id);
}

export function CapabilityGate({
  capability,
  buttonLabel,
  onRefresh,
  showReady = false,
}: {
  capability: ImportCapabilityView | undefined;
  buttonLabel?: string;
  onRefresh?: () => void;
  showReady?: boolean;
}) {
  const t = useCopy();
  const api = useApi();
  const pendingInstall = useRef<AbortController | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  useEffect(() => () => pendingInstall.current?.abort(), []);
  if (!capability || (capability.status === 'ready' && !showReady)) return null;
  const missing = capability.dependencies.find((dependency) => dependency.status !== 'ready');
  const settingsPath =
    missing?.componentId && capability.settingsPath === '/settings#components'
      ? '/settings?component=' + encodeURIComponent(missing.componentId) + '#components'
      : capability.settingsPath;
  const models = capability.dependencies.filter(
    (dependency) =>
      dependency.componentId === 'small.en' || dependency.componentId === 'large-v3-turbo',
  );
  const model =
    models.find((dependency) => dependency.status === 'ready') ??
    models.find((dependency) => dependency.status === 'installing') ??
    models[0];
  const installable = capability.dependencies.flatMap((dependency) =>
    dependency.componentId &&
    dependency.status !== 'ready' &&
    (!models.includes(dependency) || dependency === model)
      ? [{ id: dependency.componentId, jobId: dependency.jobId }]
      : [],
  );

  async function install() {
    if (pendingInstall.current) return;
    const controller = new AbortController();
    pendingInstall.current = controller;
    setInstallFailed(false);
    setInstalling(true);
    try {
      for (const dependency of installable) {
        controller.signal.throwIfAborted();
        const jobId = dependency.jobId ?? (await api.installComponent(dependency.id)).jobId;
        for (;;) {
          controller.signal.throwIfAborted();
          const job = await api.getJob(jobId);
          if (job.status === 'succeeded') break;
          if (!['queued', 'running'].includes(job.status))
            throw new Error('Installation did not complete.');
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
        onRefresh?.();
      }
    } catch {
      if (!controller.signal.aborted) setInstallFailed(true);
    } finally {
      pendingInstall.current = null;
      if (!controller.signal.aborted) {
        setInstalling(false);
        onRefresh?.();
      }
    }
  }
  return (
    <aside className="capability-gate" data-state={capability.status}>
      <header>
        <strong>
          {capability.status === 'ready' ? null : <CircleAlert size={15} aria-hidden="true" />}
          {t(capability.title, englishTitles[capability.id])}
        </strong>
        <span className="capability-gate__status" role="status">
          {t(...statusLabels[capability.status])}
        </span>
      </header>
      <ul className="capability-gate__dependencies">
        {capability.dependencies.map((dependency) => {
          const purpose = dependencyPurpose[dependency.id];
          const englishKey =
            dependency.id === 'subtitle-ocr' || dependency.id === 'english-ctc'
              ? dependency.id + '-model'
              : dependency.id;
          return (
            <li key={dependency.id}>
              <span>{t(dependency.title, englishTitles[englishKey])}</span>
              <span>{t(...statusLabels[dependency.status])}</span>
              {dependency.status !== 'ready' && dependency.downloadBytes ? (
                <span>{t('约 {0}', 'About {0}', [formatBytes(dependency.downloadBytes)])}</span>
              ) : null}
              {dependency.status !== 'ready' && purpose ? <small>{t(...purpose)}</small> : null}
              {dependency.status !== 'ready' && dependency.installNotice ? (
                <small>
                  {t(dependency.installNotice, englishNotices[dependency.installNotice])}
                </small>
              ) : null}
            </li>
          );
        })}
      </ul>
      {capability.status !== 'ready' ? (
        <div className="capability-gate__actions">
          {installable.length > 0 && !defaultTransport.baseUrl ? (
            <button
              className="button button--primary button--small"
              type="button"
              disabled={installing}
              onClick={() => void install()}
            >
              <ArrowDownToLine size={14} aria-hidden="true" />
              {installing
                ? t('正在安装所需组件…', 'Installing required components…')
                : t('立即安装所需组件', 'Install required components')}
            </button>
          ) : null}
          <Link className="button button--outline button--small" to={settingsPath}>
            {buttonLabel ??
              (capability.status === 'configuration_required'
                ? t('配置服务', 'Configure service')
                : t('管理组件', 'Manage components'))}
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
          {onRefresh ? (
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={onRefresh}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {t('刷新状态', 'Refresh status')}
            </button>
          ) : null}
          {installFailed ? (
            <small role="alert">
              {t(
                '安装未完成。请在扩展组件或处理任务中查看具体状态。',
                'Installation did not complete. Check Extensions or Tasks for details.',
              )}
            </small>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
