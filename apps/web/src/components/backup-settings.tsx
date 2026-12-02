import {
  AlertTriangle,
  Archive,
  Check,
  Clock3,
  Download,
  LoaderCircle,
  Plus,
  UploadCloud,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TaskSummary } from '@listening/contracts';
import { refreshShortcuts } from '../lib/shortcut-settings';
import { useApi } from '../api/context';
import { clearOfflineDrafts } from '../api/offline-drafts';
import { taskApi } from '../api/task-api';
import type { BackupSummary } from '../api/types';
import { useLanguage } from '../i18n/context';
import { formatDate } from '../lib/format';
import { confirmAction } from '../platform/confirm';
import { PlatformDownloadLink } from '../platform/links';
import { ErrorState } from './feedback';
import { TaskRunProgressSummary } from './task-progress';

export function BackupSettings() {
  const api = useApi();
  const { locale, t } = useLanguage();
  const restoreInput = useRef<HTMLInputElement>(null);
  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [backupTask, setBackupTask] = useState<TaskSummary | null>(null);
  const [backupTaskId, setBackupTaskId] = useState<string | null>(null);
  const [backupTaskLoadError, setBackupTaskLoadError] = useState('');
  const [backupCancelBusy, setBackupCancelBusy] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreId, setRestoreId] = useState('');
  const [restoreValid, setRestoreValid] = useState(false);
  const [validatingRestore, setValidatingRestore] = useState(false);
  const [restoreElapsed, setRestoreElapsed] = useState(0);
  const [restoreStartedAt, setRestoreStartedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const restoreController = useRef<AbortController | null>(null);
  const restoreValidationId = useRef(0);
  const backupGeneration = useRef(0);

  const activeBackup = Boolean(
    backupTaskId && (!backupTask || ['queued', 'running'].includes(backupTask.status)),
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setBackups(await api.listBackups());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '备份列表读取失败');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let current = true;
    const generation = backupGeneration.current;
    void taskApi
      .list()
      .then((tasks) => {
        const running = tasks
          .filter((task) => task.type === 'backup' && ['queued', 'running'].includes(task.status))
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
        if (current && generation === backupGeneration.current) {
          setBackupTask(running ?? null);
          setBackupTaskId(running?.id ?? null);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!backupTaskId || (backupTask && !['queued', 'running'].includes(backupTask.status))) return;
    let current = true;
    let inFlight = false;
    const generation = backupGeneration.current;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await taskApi.getSummary(backupTaskId);
        if (current && generation === backupGeneration.current) {
          setBackupTask(next);
          setBackupTaskLoadError('');
        }
      } catch (reason) {
        if (current && generation === backupGeneration.current)
          setBackupTaskLoadError(
            reason instanceof Error ? reason.message : '备份任务状态暂时无法读取。',
          );
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [backupTaskId, backupTask?.status]);

  useEffect(() => {
    if (backupTask?.status !== 'succeeded') return;
    void api
      .listBackups()
      .then(setBackups)
      .catch((reason) => setError(reason instanceof Error ? reason.message : '备份列表读取失败'));
  }, [api, backupTask?.id, backupTask?.status]);

  useEffect(() => {
    if (!validatingRestore || restoreStartedAt === null) return;
    const updateElapsed = () =>
      setRestoreElapsed(Math.floor((Date.now() - restoreStartedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [restoreStartedAt, validatingRestore]);

  useEffect(
    () => () => {
      restoreValidationId.current++;
      restoreController.current?.abort();
      restoreController.current = null;
    },
    [],
  );

  async function createBackup() {
    setSaving('backup');
    setError('');
    try {
      const created = await api.createBackup();
      if (!created.jobId) throw new Error('备份任务没有返回任务编号。');
      backupGeneration.current++;
      setBackupTaskId(created.jobId);
      setBackupTask(null);
      setBackupTaskLoadError('');
      setNotice('备份已加入处理任务，可离开本页。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法创建备份');
    } finally {
      setSaving('');
    }
  }

  async function validateRestore(file: File) {
    restoreController.current?.abort();
    const controller = new AbortController();
    restoreController.current = controller;
    const validationId = ++restoreValidationId.current;
    setRestoreFile(file);
    setRestoreId('');
    setRestoreValid(false);
    setValidatingRestore(true);
    setRestoreStartedAt(Date.now());
    setRestoreElapsed(0);
    setSaving('restore');
    setError('');
    try {
      const result = await api.validateRestore(file, controller.signal);
      if (validationId !== restoreValidationId.current) return;
      setRestoreId(result.restoreId);
      setRestoreValid(result.valid);
      setNotice(
        result.valid
          ? '备份校验通过。确认后才会替换当前个人数据。'
          : result.message || '备份校验未通过。',
      );
    } catch (reason) {
      if (validationId === restoreValidationId.current && !controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : '无法校验备份文件');
    } finally {
      if (validationId === restoreValidationId.current) {
        if (restoreController.current === controller) restoreController.current = null;
        setValidatingRestore(false);
        setRestoreStartedAt(null);
        setRestoreElapsed(0);
        setSaving('');
      }
    }
  }

  function cancelRestoreValidation() {
    restoreValidationId.current++;
    restoreController.current?.abort();
    restoreController.current = null;
    setValidatingRestore(false);
    setRestoreStartedAt(null);
    setRestoreElapsed(0);
    setSaving('');
    setNotice('备份校验已取消。');
  }

  async function cancelBackup() {
    if (!backupTaskId) return;
    const generation = ++backupGeneration.current;
    setBackupCancelBusy(true);
    try {
      await api.cancelJob(backupTaskId);
      const next = await taskApi.getSummary(backupTaskId);
      if (generation === backupGeneration.current) {
        setBackupTask(next);
        setBackupTaskLoadError('');
      }
    } catch (reason) {
      if (generation === backupGeneration.current)
        setBackupTaskLoadError(reason instanceof Error ? reason.message : '取消备份任务失败');
    } finally {
      setBackupCancelBusy(false);
    }
  }

  function retryBackupTask() {
    if (!backupTaskId) return;
    const generation = backupGeneration.current;
    setBackupTaskLoadError('');
    void taskApi
      .getSummary(backupTaskId)
      .then((next) => {
        if (generation === backupGeneration.current) setBackupTask(next);
      })
      .catch((reason) => {
        if (generation === backupGeneration.current)
          setBackupTaskLoadError(
            reason instanceof Error ? reason.message : '备份任务状态暂时无法读取。',
          );
      });
  }

  async function applyRestore() {
    if (!restoreId || !restoreValid) return;
    if (
      !(await confirmAction(
        t(
          '恢复会替换当前个人材料和学习记录。继续执行？',
          'Restoring replaces your current materials and study records. Continue?',
        ),
      ))
    )
      return;
    setSaving('restore');
    try {
      await api.applyRestore(restoreId);
      void refreshShortcuts(true).catch(() => undefined);
      const draftsCleared = await clearOfflineDrafts()
        .then(() => true)
        .catch(() => false);
      setNotice(
        draftsCleared
          ? '恢复已完成。页面数据将重新加载。'
          : '恢复已完成，但本机听写草稿未能清理，请稍后检查。',
      );
      setRestoreFile(null);
      setRestoreId('');
      setRestoreValid(false);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '恢复没有完成');
    } finally {
      setSaving('');
    }
  }

  return (
    <section className="settings-section" aria-labelledby="backups-title">
      <div className="settings-section-heading">
        <div>
          <h2 id="backups-title">{t('数据备份与恢复', 'Backup and restore')}</h2>
          <p>{t('备份包括学习记录和引用的媒体，不包含 API 密钥与代理认证信息。')}</p>
        </div>
        <button
          className="button button--primary button--small"
          onClick={() => void createBackup()}
          disabled={saving === 'backup' || activeBackup}
        >
          {saving === 'backup' ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}
          {t('创建完整备份')}
        </button>
      </div>
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {notice ? (
        <div className="notice notice--success" role="status">
          <Check size={15} />
          {t(notice)}
        </div>
      ) : null}
      {backupTaskId ? (
        <div className="backup-task" aria-label={t('备份任务')}>
          <strong role="status">
            {!backupTask
              ? t('备份已加入处理任务，可离开本页。')
              : backupTask.status === 'succeeded'
                ? t('备份已完成。')
                : backupTask.status === 'failed'
                  ? t('备份失败：{0}', undefined, [backupTask.error || backupTask.stage])
                  : backupTask.status === 'cancelled'
                    ? t('备份任务已取消。')
                    : t('备份已加入处理任务，可离开本页。')}
          </strong>
          {backupTaskLoadError ? (
            <span className="backup-task__error" role="alert">
              {t('任务状态暂时无法读取：{0}', undefined, [t(backupTaskLoadError)])}
            </span>
          ) : null}
          {backupTask?.progress ? <TaskRunProgressSummary progress={backupTask.progress} /> : null}
          <div className="backup-task__actions">
            <Link
              className="button button--outline button--small"
              to={'/jobs?task=' + encodeURIComponent(backupTaskId)}
            >
              {t('查看处理任务')}
            </Link>
            {backupTaskLoadError ? (
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={retryBackupTask}
              >
                {t('重试读取')}
              </button>
            ) : null}
            {activeBackup ? (
              <button
                type="button"
                className="button button--quiet button--small"
                disabled={backupCancelBusy}
                onClick={() => void cancelBackup()}
              >
                {backupCancelBusy ? <LoaderCircle className="spin" size={14} /> : <X size={14} />}
                {t('取消备份')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {backups.length ? (
        <div className="backup-list">
          {backups.map((backup) => (
            <div className="backup-row" key={backup.id}>
              <span className={'backup-icon backup-icon--' + backup.status}>
                {backup.status === 'succeeded' ? (
                  <Check size={16} />
                ) : backup.status === 'failed' ? (
                  <AlertTriangle size={16} />
                ) : (
                  <Clock3 size={16} />
                )}
              </span>
              <span className="backup-main">
                <strong>
                  {t('{0} 的完整备份', 'Full backup · {0}', [
                    formatDate(
                      backup.createdAt,
                      {
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      },
                      locale,
                    ),
                  ])}
                </strong>
                <small>
                  {backup.status === 'succeeded'
                    ? t('已完成')
                    : backup.status === 'failed'
                      ? t('失败')
                      : t('处理中')}
                  {backup.sizeBytes
                    ? ' · ' + (backup.sizeBytes / 1024 / 1024).toFixed(1) + ' MB'
                    : ''}
                </small>
              </span>
              {backup.status === 'succeeded' ? (
                <PlatformDownloadLink
                  className="icon-button"
                  href={api.getBackupDownloadUrl(backup.id)}
                  data-tooltip={t('下载备份')}
                  aria-label={t('下载备份')}
                >
                  <Download size={16} />
                </PlatformDownloadLink>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="backup-empty" role="status">
          {loading ? (
            <LoaderCircle size={17} className="spin" aria-hidden="true" />
          ) : (
            <Archive size={17} aria-hidden="true" />
          )}
          {loading ? t('正在读取备份记录…', 'Loading backup history…') : t('尚未创建备份。')}
        </p>
      )}
      <section
        className="restore-area"
        id="backup-restore"
        aria-labelledby="backup-restore-title"
        tabIndex={-1}
      >
        <div>
          <strong id="backup-restore-title">{t('从备份恢复')}</strong>
          <small>{t('先验证文件版本和媒体完整性，通过后再确认替换。')}</small>
        </div>
        <input
          ref={restoreInput}
          type="file"
          accept=".zip,application/zip"
          className="visually-hidden"
          tabIndex={-1}
          aria-label={t('备份 ZIP 文件', 'Backup ZIP file')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void validateRestore(file);
          }}
        />
        {restoreFile ? <span className="restore-filename">{restoreFile.name}</span> : null}
        <button
          className="button button--outline button--small"
          onClick={() => restoreInput.current?.click()}
        >
          <UploadCloud size={15} />
          {t('选择备份')}
        </button>
        {validatingRestore ? (
          <>
            <span className="restore-status" role="status">
              {t('正在校验备份，已等待 {0} 秒。', undefined, [restoreElapsed])}
            </span>
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={cancelRestoreValidation}
            >
              <X size={14} />
              {t('取消校验')}
            </button>
          </>
        ) : null}
        {restoreValid ? (
          <button
            className="button button--danger button--small"
            onClick={() => void applyRestore()}
            disabled={saving === 'restore'}
          >
            {saving === 'restore' ? t('恢复中…') : t('确认恢复')}
          </button>
        ) : null}
      </section>
      {restoreFile && !validatingRestore && !restoreValid ? (
        <div className="restore-warning">
          <AlertTriangle size={15} />
          {t('当前选择的备份尚未通过校验。')}
        </div>
      ) : null}
    </section>
  );
}
