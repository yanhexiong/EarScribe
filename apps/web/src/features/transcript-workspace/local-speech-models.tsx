import { useCopy } from '../../i18n/context';
import { confirmAction } from '../../platform/confirm';
import { useCallback, useEffect, useState } from 'react';
import { Download, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import type { LocalSpeechModelId, LocalSpeechSettings } from '@listening/contracts';
import { useApi } from '../../api/context';
import { SourceChoice } from '../../components/source-choice';
import { formatBytes } from '../../lib/progress-units';
import { LocalRuntimeInstall } from './local-runtime-install';
import { TaskBanner } from './task-banner';
import './local-speech-models.css';

export interface LocalSpeechState {
  settings: LocalSpeechSettings | null;
  loading: boolean;
  error: string;
  operation: string;
  taskIds: Partial<Record<LocalSpeechModelId, string>>;
  refresh: () => Promise<void>;
  /** Resolves to whether the address was saved. */
  setDownloadSource: (value: string) => Promise<boolean>;
  /** null is the official PyPI index; resolves to whether it was saved. */
  setPythonIndex: (value: string | null) => Promise<boolean>;
  download: (modelId: LocalSpeechModelId) => Promise<void>;
  remove: (modelId: LocalSpeechModelId) => Promise<void>;
  clearTask: (modelId: LocalSpeechModelId) => void;
}

export function useLocalSpeechState(): LocalSpeechState {
  const api = useApi();
  const [settings, setSettings] = useState<LocalSpeechSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [operation, setOperation] = useState('');
  const [taskIds, setTaskIds] = useState<Partial<Record<LocalSpeechModelId, string>>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setSettings(await api.getLocalSpeechSettings());
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法读取本地语音模型状态。');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setDownloadSource = useCallback(
    async (value: string) => {
      setOperation('source');
      setError('');
      try {
        setSettings(await api.setLocalSpeechDownloadSource(value.trim()));
        return true;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '保存下载源失败，请检查地址后重试。');
        return false;
      } finally {
        setOperation('');
      }
    },
    [api],
  );

  const setPythonIndex = useCallback(
    async (value: string | null) => {
      setOperation('python-index');
      setError('');
      try {
        setSettings(await api.setLocalSpeechPythonIndex(value));
        return true;
      } catch (reason) {
        setError(
          reason instanceof Error ? reason.message : '保存 Python 软件包源失败，请检查地址后重试。',
        );
        return false;
      } finally {
        setOperation('');
      }
    },
    [api],
  );

  const download = useCallback(
    async (modelId: LocalSpeechModelId) => {
      setOperation(modelId);
      setError('');
      try {
        const result = await api.downloadLocalSpeechModel(modelId);
        setTaskIds((current) => ({ ...current, [modelId]: result.jobId }));
        await refresh();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '无法下载本地语音模型。');
      } finally {
        setOperation('');
      }
    },
    [api, refresh],
  );

  const remove = useCallback(
    async (modelId: LocalSpeechModelId) => {
      if (!(await confirmAction('删除模型文件后，离线转写前需要重新下载。确认删除？'))) return;
      setOperation(modelId);
      setError('');
      try {
        setSettings(await api.deleteLocalSpeechModel(modelId));
        setTaskIds((current) => ({ ...current, [modelId]: undefined }));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '删除本地语音模型失败。');
      } finally {
        setOperation('');
      }
    },
    [api],
  );

  const clearTask = useCallback((modelId: LocalSpeechModelId) => {
    setTaskIds((current) => ({ ...current, [modelId]: undefined }));
  }, []);

  return {
    settings,
    loading,
    error,
    operation,
    taskIds,
    refresh,
    setDownloadSource,
    setPythonIndex,
    download,
    remove,
    clearTask,
  };
}

export function LocalSpeechModelsPanel({
  state,
  compact = false,
  selectedModelId,
  allowDelete = false,
}: {
  state: LocalSpeechState;
  compact?: boolean;
  selectedModelId?: LocalSpeechModelId;
  allowDelete?: boolean;
}) {
  const t = useCopy();
  const { settings } = state;
  if (state.loading && !settings)
    return (
      <p className="local-speech-models__status" role="status">
        {t('正在读取本地模型状态…')}
      </p>
    );

  return (
    <div className={'local-speech-models' + (compact ? ' is-compact' : '')}>
      {!compact ? (
        <div className="local-speech-models__heading">
          <div>
            <h3>{t('本地语音模型')}</h3>
            <p>
              {settings
                ? t('转写只在本机处理。模型首次使用前需要下载。')
                : t('正在检查本地语音运行环境。')}
            </p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label={t('刷新本地模型状态')}
            data-tooltip={t('刷新本地模型状态')}
            disabled={state.loading}
            onClick={() => void state.refresh()}
          >
            {state.loading ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}
          </button>
        </div>
      ) : null}
      {settings && !settings.runtime.configured ? (
        <LocalRuntimeInstall
          reason={settings.runtime.reason || '本地语音运行环境未安装。'}
          onSettled={() => void state.refresh()}
        >
          {!compact ? <PythonIndexField state={state} /> : null}
        </LocalRuntimeInstall>
      ) : null}
      {!compact ? <DownloadSourceField state={state} /> : null}
      <div className="local-speech-models__list" aria-label={t('本地语音模型列表')}>
        {(settings?.models ?? []).map((model) => {
          const taskId = state.taskIds[model.id] ?? model.downloadJobId ?? '';
          return (
            <article
              className={
                'local-speech-model' + (model.id === selectedModelId ? ' is-selected' : '')
              }
              data-model-id={model.id}
              key={model.id}
            >
              <div className="local-speech-model__info">
                <strong>{model.name}</strong>
                <span>
                  {model.state === 'ready'
                    ? t('已下载 · 可离线使用')
                    : model.state === 'partial'
                      ? t('下载未完成 · {0} / {1}', undefined, [
                          formatBytes(model.downloadedBytes),
                          formatBytes(model.sizeBytes),
                        ])
                      : model.state === 'downloading'
                        ? taskId
                          ? t('正在下载')
                          : t('正在下载 · {0} / {1}', undefined, [
                              formatBytes(model.downloadedBytes),
                              formatBytes(model.sizeBytes),
                            ])
                        : t('需下载 {0}', undefined, [formatBytes(model.sizeBytes)])}
                  {t(' · 预计约 {0} 倍音频时长', undefined, [
                    model.secondsPerAudioSecond.toFixed(2),
                  ])}
                </span>
              </div>
              {model.state === 'ready' && allowDelete ? (
                <button
                  type="button"
                  className="button button--quiet button--small"
                  disabled={Boolean(state.operation)}
                  onClick={() => void state.remove(model.id)}
                >
                  {state.operation === model.id ? (
                    <LoaderCircle className="spin" size={15} />
                  ) : (
                    <Trash2 size={15} />
                  )}
                  {t('删除')}
                </button>
              ) : model.state === 'ready' ? (
                <span className="local-speech-model__ready" role="status">
                  {t('已安装')}
                </span>
              ) : model.state === 'downloading' && taskId ? null : (
                <button
                  type="button"
                  className="button button--outline button--small"
                  disabled={Boolean(state.operation)}
                  onClick={() => void state.download(model.id)}
                >
                  {state.operation === model.id ? (
                    <LoaderCircle className="spin" size={15} />
                  ) : (
                    <Download size={15} />
                  )}
                  {model.state === 'partial' ? t('继续下载') : t('下载模型')}
                </button>
              )}
              {taskId ? (
                <ModelDownloadBanner
                  state={state}
                  modelId={model.id}
                  modelName={model.name}
                  taskId={taskId}
                />
              ) : null}
            </article>
          );
        })}
      </div>
      {settings?.models.length === 0 ? (
        <p role="status">{t('本地语音模型清单暂不可用，请检查本地服务。')}</p>
      ) : null}
      {state.error ? (
        <p className="local-speech-models__error" role="alert">
          {t(state.error)}
        </p>
      ) : null}
    </div>
  );
}

function ModelDownloadBanner({
  state,
  modelId,
  modelName,
  taskId,
}: {
  state: LocalSpeechState;
  modelId: LocalSpeechModelId;
  modelName: string;
  taskId: string;
}) {
  const t = useCopy();
  return (
    <TaskBanner
      taskId={taskId}
      title={t('下载 {0}', undefined, [modelName])}
      onSettled={() => void state.refresh()}
      successText={() => '模型已下载并校验，可以离线转写。'}
      failureAction={
        <button
          type="button"
          className="button button--outline button--small"
          onClick={() => void state.download(modelId)}
        >
          {t('重新下载')}
        </button>
      }
      onDismiss={() => {
        void state.refresh();
        state.clearTask(modelId);
      }}
    />
  );
}

const MODEL_SOURCES = [
  { value: 'https://huggingface.co', label: 'Hugging Face 官方', hint: '海外网络通常更快' },
  { value: 'https://hf-mirror.com', label: 'hf-mirror 镜像', hint: '国内网络通常更快' },
] as const;

export function DownloadSourceField({ state }: { state: LocalSpeechState }) {
  return (
    <SourceChoice
      legend="模型下载源"
      presets={MODEL_SOURCES}
      value={state.settings?.downloadSource ?? MODEL_SOURCES[0].value}
      saving={state.operation === 'source'}
      disabled={!state.settings}
      onSave={state.setDownloadSource}
    />
  );
}

const PYPI = 'https://pypi.org/simple';
const PYTHON_INDEXES = [
  { value: PYPI, label: 'PyPI 官方', hint: '海外网络通常更快' },
  {
    value: 'https://pypi.tuna.tsinghua.edu.cn/simple',
    label: '清华 TUNA 镜像',
    hint: '国内网络通常更快',
  },
  { value: 'https://mirrors.aliyun.com/pypi/simple', label: '阿里云镜像', hint: '国内备用' },
] as const;

export function PythonIndexField({ state }: { state: LocalSpeechState }) {
  return (
    <SourceChoice
      legend="Python 软件包源"
      presets={PYTHON_INDEXES}
      value={state.settings?.pythonIndex ?? PYPI}
      saving={state.operation === 'python-index'}
      disabled={!state.settings}
      onSave={(value) =>
        state.setPythonIndex(value.replace(/\/+$/, '') === PYPI ? null : value.trim())
      }
    />
  );
}
