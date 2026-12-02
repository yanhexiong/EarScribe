import type { TaskDetail, TaskSummary } from '@listening/contracts';
import { useCallback, useEffect, useState } from 'react';
import { taskApi } from '../api/task-api';

export type TaskDetailState =
  | { status: 'idle' }
  | { status: 'loading'; key: string }
  | { status: 'loaded'; key: string; detail: TaskDetail }
  | { status: 'error'; key: string; message: string };

export function taskDetailKey(task: TaskSummary, version = task.updatedAt) {
  return JSON.stringify([task.id, version]);
}

export function useTaskDetail(
  task: TaskSummary | null,
  options: { enabled?: boolean; version?: string } = {},
) {
  const enabled = options.enabled ?? true;
  const key = task && enabled ? taskDetailKey(task, options.version) : null;
  const [retryVersion, setRetryVersion] = useState(0);
  const [resource, setResource] = useState<TaskDetailState>({ status: 'idle' });

  useEffect(() => {
    if (!enabled || !task || !key) {
      setResource({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setResource({ status: 'loading', key });

    // Deferring one microtask lets StrictMode's setup/cleanup probe cancel before I/O starts.
    queueMicrotask(() => {
      if (!active) return;
      void taskApi
        .get(task.id, controller.signal)
        .then((detail) => {
          if (active) setResource({ status: 'loaded', key, detail });
        })
        .catch((reason) => {
          if (!active || controller.signal.aborted) return;
          setResource({
            status: 'error',
            key,
            message:
              reason instanceof Error && reason.message ? reason.message : '任务详情暂时无法读取',
          });
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, key, retryVersion, task?.id]);

  const retry = useCallback(() => setRetryVersion((version) => version + 1), []);
  const state =
    resource.status !== 'idle' && resource.key === key ? resource : { status: 'idle' as const };

  return { state, retry };
}
