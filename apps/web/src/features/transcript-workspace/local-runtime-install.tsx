import { useCopy } from '../../i18n/context';
import { Download, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { useApi } from '../../api/context';
import { TaskBanner } from './task-banner';
import './local-runtime-install.css';

/**
 * The shared offline runtime (speech and OCR) is missing: says why and installs it from a
 * cancellable job. `onSettled` refreshes whatever reads the runtime state once the job ends.
 */
export function LocalRuntimeInstall({
  reason,
  onSettled,
  children,
}: {
  reason: string;
  onSettled: () => void;
  /** Settings shown before the first install, such as the Python package source. */
  children?: ReactNode;
}) {
  const t = useCopy();
  const api = useApi();
  const [taskId, setTaskId] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  async function install() {
    setStarting(true);
    setError('');
    try {
      setTaskId((await api.installLocalRuntime()).jobId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法开始安装，请稍后重试。');
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="local-runtime-install">
      <p className="local-runtime-install__reason">{t(reason)}</p>
      {taskId ? (
        <TaskBanner
          taskId={taskId}
          title={t('安装本地运行环境')}
          successText={() => '运行环境已安装，可以离线处理。'}
          onSettled={onSettled}
          failureAction={
            <button
              type="button"
              className="button button--outline button--small"
              disabled={starting}
              onClick={() => void install()}
            >
              {t('重新安装')}
            </button>
          }
          onDismiss={() => setTaskId('')}
        />
      ) : (
        <>
          {children}
          <div className="local-runtime-install__actions">
            <button
              type="button"
              className="button button--primary button--small"
              disabled={starting}
              onClick={() => void install()}
            >
              {starting ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
              {t('安装本地运行环境')}
            </button>
            <span>
              {t('需要下载 Python 依赖，通常要几分钟。装好后语音转写和画面字幕识别都能离线使用。')}
            </span>
          </div>
        </>
      )}
      {error ? (
        <p className="local-runtime-install__error" role="alert">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}
