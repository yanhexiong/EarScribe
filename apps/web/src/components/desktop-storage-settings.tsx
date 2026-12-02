import { Cpu, FolderOpen, HardDrive, LoaderCircle, RefreshCw, Save, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useCopy } from '../i18n/context';
import { formatBytes } from '../lib/progress-units';
import { confirmAction } from '../platform/confirm';
import {
  desktopSettings,
  type DesktopStorage,
  type DesktopStorageUsage,
  type StorageKind,
} from '../platform/desktop';
import './desktop-storage-settings.css';

export function useDesktopStorage(enabled: boolean) {
  const bridge = useMemo(() => (enabled ? desktopSettings() : null), [enabled]);
  const [current, setCurrent] = useState<DesktopStorage>();
  const [error, setError] = useState('');
  const [usage, setUsage] = useState<DesktopStorageUsage>();
  const [scan, setScan] = useState(0);
  useEffect(() => {
    let live = true;
    if (bridge)
      void bridge.get().then(
        (value) => {
          if (live) setCurrent(value);
        },
        (reason) => {
          if (live) setError(String(reason));
        },
      );
    return () => {
      live = false;
    };
  }, [bridge]);
  useEffect(() => {
    if (!bridge || !current) return;
    let live = true;
    setUsage(undefined);
    void bridge.usage().then(
      (value) => {
        if (live) setUsage(value);
      },
      () => {
        if (live) setUsage({ dataBytes: null, extensionsBytes: null });
      },
    );
    return () => {
      live = false;
    };
  }, [bridge, current, scan]);
  return { bridge, current, error, setError, usage, refreshUsage: () => setScan((value) => value + 1) };
}

type StorageState = ReturnType<typeof useDesktopStorage>;

export function DesktopStorageSettings({ state, children }: { state: StorageState; children: ReactNode }) {
  const t = useCopy();
  const { current, bridge, error, setError, usage, refreshUsage } = state;
  const [dataDir, setDataDir] = useState('');
  const [extensionsDir, setExtensionsDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [reopening, setReopening] = useState(false);
  useEffect(() => {
    if (!current) return;
    setDataDir(current.dataDir);
    setExtensionsDir(current.extensionsDir);
  }, [current]);

  if (!bridge) return <>{children}</>;
  const changedData = Boolean(current && current.dataDir !== dataDir);
  const changedExtensions = Boolean(current && current.extensionsDir !== extensionsDir);
  const working = busy || reopening;

  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function reopenSetup() {
    if (
      !(await confirmAction(
        t(
          '现在重新打开初始化向导？本地服务和进行中的任务会先停止。',
          'Reopen setup now? The local service and any running tasks will stop first.',
        ),
      ))
    )
      return;
    setReopening(true);
    setError('');
    try {
      await bridge!.reopenSetup();
    } catch (reason) {
      setError(String(reason));
      setReopening(false);
    }
  }

  function field(
    kind: StorageKind,
    title: string,
    hint: string,
    value: string,
    locked: boolean,
    set: (value: string) => void,
  ) {
    const bytes = kind === 'data' ? usage?.dataBytes : usage?.extensionsBytes;
    const size =
      bytes === undefined
        ? t('正在统计占用…', 'Measuring disk usage…')
        : bytes === null
          ? t('无法读取磁盘占用', 'Disk usage unavailable')
          : t('已占用 {0}', '{0} used', [formatBytes(bytes)]);
    return (
      <div className="storage-location__row">
        <label className="field-label">
          <span>{title}</span>
          <input
            value={value}
            onChange={(event) => set(event.currentTarget.value)}
            readOnly={locked}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <div className="storage-location__actions">
          <button
            type="button"
            className="button button--outline button--small"
            disabled={working || locked}
            onClick={() =>
              void perform(async () => {
                const file = await bridge?.pick(kind);
                if (file) set(file);
              })
            }
          >
            {t('选择文件夹…', 'Choose folder…')}
          </button>
          <button
            type="button"
            className="button button--quiet button--small"
            disabled={working}
            onClick={() => void perform(() => bridge!.open(kind))}
          >
            <FolderOpen size={15} /> {t('打开文件夹', 'Open folder')}
          </button>
        </div>
        <div className="storage-location__details">
          <p className="muted">
            {locked
              ? t('此目录由启动环境变量指定。', 'This folder is set by an environment variable.')
              : hint}
          </p>
          <span className="storage-location__usage" role="status">
            <HardDrive size={14} aria-hidden="true" /> {size}
          </span>
        </div>
      </div>
    );
  }

  return (
    <>
    <section className="settings-section" aria-labelledby="storage-location-title">
      <div className="settings-section-heading">
        <div>
          <h2 id="storage-location-title">{t('存储位置', 'Storage locations')}</h2>
          <p>
            {t(
              '项目数据与扩展模型可分别存放。切换目录后，原文件仍留在原位置。',
              'Choose separate folders for project data and extensions. Existing files stay in their original folders.',
            )}
          </p>
        </div>
      </div>
      {error ? (
        <p role="alert" className="notice notice--error">
          {t(error)}
        </p>
      ) : null}
      {!current && !error ? (
        <p role="status">{t('正在读取桌面存储位置…', 'Reading desktop storage locations…')}</p>
      ) : null}
      {current ? (
        <div className="storage-location">
          {field(
            'data',
            t('项目与学习数据位置', 'Project and learning data'),
            t(
              '数据库、材料、学习记录与备份。',
              'Database, materials, learning history, and backups.',
            ),
            dataDir,
            current.dataLocked,
            setDataDir,
          )}
          {field(
            'extensions',
            t('扩展组件与本地模型位置', 'Extensions and local models'),
            t(
              '媒体工具、本地推理环境与按需下载的模型。',
              'Media tools, local runtime, and on-demand models.',
            ),
            extensionsDir,
            current.extensionsLocked,
            setExtensionsDir,
          )}
          <button
            type="button"
            className="button button--primary"
            disabled={
              working ||
              (!changedData && !changedExtensions) ||
              !dataDir.trim() ||
              !extensionsDir.trim()
            }
            onClick={async () => {
              if (
                !(await confirmAction(
                  t(
                    '保存目录并重启本地服务？进行中的任务会停止，可在重新进入后继续。',
                    'Save the folders and restart the local service? In-progress tasks will stop and can be resumed after restart.',
                  ),
                ))
              )
                return;
              void perform(() =>
                bridge.update({
                  ...(changedData ? { dataDir: dataDir.trim() } : {}),
                  ...(changedExtensions ? { extensionsDir: extensionsDir.trim() } : {}),
                  restartNow: true,
                }),
              );
            }}
          >
            {busy ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}{' '}
            {t('保存并立即重启生效', 'Save and restart service')}
          </button>
        </div>
      ) : null}
    </section>
    {children}
    {current ? (
          <footer className="storage-location__tools" aria-label={t('桌面工具', 'Desktop tools')}>
            <div className="storage-location__identity">
              <strong>v{current.version}</strong>
              <span>
                <Cpu size={14} aria-hidden="true" />
                {t('本地单机 · Worker 按需运行', 'Local desktop · Worker runs on demand')}
              </span>
            </div>
            <div className="storage-location__actions">
              <button
                type="button"
                className="button button--quiet button--small"
                disabled={working || !usage}
                onClick={refreshUsage}
              >
                <RefreshCw size={15} aria-hidden="true" /> {t('刷新磁盘占用', 'Refresh disk usage')}
              </button>
              <button
                type="button"
                className="button button--outline button--small"
                disabled={working}
                onClick={() => void perform(() => bridge.openLogs())}
              >
                <FolderOpen size={15} aria-hidden="true" /> {t('打开日志目录', 'Open logs folder')}
              </button>
              <button
                type="button"
                className="button button--outline button--small"
                disabled={working || current.dataLocked}
                onClick={() => void reopenSetup()}
              >
                {reopening ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Settings2 size={15} aria-hidden="true" />
                )}
                {t('重新运行首次初始化向导', 'Rerun first-time setup')}
              </button>
            </div>
          </footer>
      ) : null}
    </>
  );
}
