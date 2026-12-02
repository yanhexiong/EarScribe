import { useCallback, useSyncExternalStore } from 'react';
import type { TaskSummary } from '@listening/contracts';
import { taskApi, TaskApiFailure } from '../../api/task-api';

export interface TaskState {
  task: TaskSummary | null;
  error: string;
  loading: boolean;
  notFound: boolean;
}

interface TaskEntry {
  state: TaskState;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
  request: Promise<void> | null;
  visibilityHandler: (() => void) | null;
}

const entries = new Map<string, TaskEntry>();
interface MaterialTaskList {
  tasks: TaskSummary[];
  error: string;
  loading: boolean;
}
interface MaterialListEntry {
  state: MaterialTaskList;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
  request: Promise<void> | null;
  visibilityHandler: (() => void) | null;
}
const materialTaskLists = new Map<string, MaterialListEntry>();
const terminalStatuses = new Set(['succeeded', 'needs_review', 'failed', 'cancelled']);

function getEntry(taskId: string): TaskEntry {
  let entry = entries.get(taskId);
  if (!entry) {
    entry = {
      state: { task: null, error: '', loading: true, notFound: false },
      listeners: new Set(),
      timer: null,
      controller: null,
      request: null,
      visibilityHandler: null,
    };
    entries.set(taskId, entry);
  }
  return entry;
}

function publish(entry: TaskEntry, state: TaskState): void {
  entry.state = state;
  for (const listener of entry.listeners) listener();
}

function schedule(entry: TaskEntry, taskId: string, delayMs: number): void {
  if (entry.timer || !entry.listeners.size || document.visibilityState === 'hidden') return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void poll(entry, taskId);
  }, delayMs);
}

async function poll(entry: TaskEntry, taskId?: string): Promise<void> {
  const id = taskId ?? [...entries.entries()].find(([, value]) => value === entry)?.[0];
  if (!id || !entry.listeners.size || entry.request || document.visibilityState === 'hidden')
    return;
  const controller = new AbortController();
  entry.controller = controller;
  let retryable = true;
  const request = taskApi
    .getSummary(id, controller.signal)
    .then((task) => {
      if (entry.controller !== controller) return;
      publish(entry, { task, error: '', loading: false, notFound: false });
      if (!terminalStatuses.has(task.status)) schedule(entry, id, 1800);
    })
    .catch((reason: unknown) => {
      if (controller.signal.aborted || entry.controller !== controller) return;
      const error = reason instanceof Error ? reason.message : '读取任务失败';
      if (reason instanceof TaskApiFailure && reason.status === 404) {
        retryable = false;
        publish(entry, { task: null, error, loading: false, notFound: true });
      } else {
        publish(entry, { ...entry.state, error, loading: false });
        schedule(entry, id, 3500);
      }
    })
    .finally(() => {
      if (entry.request === request) entry.request = null;
      if (entry.controller === controller) entry.controller = null;
      if (
        retryable &&
        entry.listeners.size &&
        !entry.timer &&
        !terminalStatuses.has(entry.state.task?.status ?? '')
      )
        schedule(entry, id, 1000);
    });
  entry.request = request;
  await request;
}

function subscribe(taskId: string, listener: () => void): () => void {
  const entry = getEntry(taskId);
  const wasEmpty = entry.listeners.size === 0;
  entry.listeners.add(listener);
  if (wasEmpty) {
    entry.visibilityHandler = () => {
      if (document.visibilityState === 'hidden') {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        entry.controller?.abort();
      } else void poll(entry, taskId);
    };
    document.addEventListener('visibilitychange', entry.visibilityHandler);
    void poll(entry, taskId);
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size) return;
    if (entry.visibilityHandler)
      document.removeEventListener('visibilitychange', entry.visibilityHandler);
    entry.visibilityHandler = null;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.controller?.abort();
    entry.controller = null;
    entry.request = null;
  };
}

function getMaterialList(materialId: string): MaterialListEntry {
  let entry = materialTaskLists.get(materialId);
  if (!entry) {
    entry = {
      state: { tasks: [], error: '', loading: true },
      listeners: new Set(),
      timer: null,
      controller: null,
      request: null,
      visibilityHandler: null,
    };
    materialTaskLists.set(materialId, entry);
  }
  return entry;
}

function publishMaterialList(entry: MaterialListEntry, state: MaterialTaskList): void {
  entry.state = state;
  for (const listener of entry.listeners) listener();
}

function scheduleMaterialList(entry: MaterialListEntry, materialId: string, delayMs = 5000): void {
  if (entry.timer || !entry.listeners.size || document.visibilityState === 'hidden') return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void refreshMaterialTasks(entry, materialId);
  }, delayMs);
}

async function refreshMaterialTasks(entry: MaterialListEntry, materialId: string): Promise<void> {
  if (!entry.listeners.size || document.visibilityState === 'hidden') return;
  if (entry.request) return entry.request;
  const controller = new AbortController();
  entry.controller = controller;
  const request = taskApi
    .list(controller.signal)
    .then((tasks) => {
      if (controller.signal.aborted || entry.controller !== controller) return;
      const matching = tasks
        .filter(
          (task) =>
            task.inputSummary.materialId === materialId ||
            task.outputSummary?.fields?.materialId === materialId,
        )
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      publishMaterialList(entry, { tasks: matching, error: '', loading: false });
    })
    .catch((reason: unknown) => {
      if (controller.signal.aborted || entry.controller !== controller) return;
      publishMaterialList(entry, {
        ...entry.state,
        error: reason instanceof Error ? reason.message : '材料任务暂时无法读取',
        loading: false,
      });
    })
    .finally(() => {
      if (entry.request === request) entry.request = null;
      if (entry.controller === controller) entry.controller = null;
      scheduleMaterialList(entry, materialId);
    });
  entry.request = request;
  await request;
}

function subscribeMaterialTasks(materialId: string, listener: () => void): () => void {
  const entry = getMaterialList(materialId);
  const wasEmpty = entry.listeners.size === 0;
  entry.listeners.add(listener);
  if (wasEmpty) {
    entry.visibilityHandler = () => {
      if (document.visibilityState === 'hidden') {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        entry.controller?.abort();
      } else void refreshMaterialTasks(entry, materialId);
    };
    document.addEventListener('visibilitychange', entry.visibilityHandler);
    void refreshMaterialTasks(entry, materialId);
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size) return;
    if (entry.visibilityHandler)
      document.removeEventListener('visibilitychange', entry.visibilityHandler);
    entry.visibilityHandler = null;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.controller?.abort();
    entry.controller = null;
    entry.request = null;
  };
}

export function useTask(taskId: string | null | undefined): TaskState & {
  cancel(): Promise<void>;
  refresh(): Promise<void>;
} {
  const id = taskId ?? '';
  const subscribeToTask = useCallback(
    (listener: () => void) => (id ? subscribe(id, listener) : () => {}),
    [id],
  );
  const getTaskSnapshot = useCallback(() => (id ? getEntry(id).state : EMPTY), [id]);
  const state = useSyncExternalStore(subscribeToTask, getTaskSnapshot, () => EMPTY);
  const refresh = useCallback(async () => {
    if (id) await poll(getEntry(id), id);
  }, [id]);
  const cancel = useCallback(async () => {
    if (!id) return;
    const entry = getEntry(id);
    try {
      await taskApi.stop(id);
      entry.controller?.abort();
      if (entry.request) await entry.request;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      await poll(entry, id);
    } catch (reason) {
      publish(entry, {
        ...entry.state,
        error: reason instanceof Error ? reason.message : '取消任务失败。',
      });
    }
  }, [id]);
  return {
    ...state,
    refresh,
    cancel,
  };
}

export function useMaterialTasks(materialId: string | null | undefined): MaterialTaskList & {
  refresh(): Promise<void>;
} {
  const id = materialId ?? '';
  const subscribeToMaterial = useCallback(
    (listener: () => void) => (id ? subscribeMaterialTasks(id, listener) : () => {}),
    [id],
  );
  const getMaterialSnapshot = useCallback(
    () => (id ? getMaterialList(id).state : EMPTY_LIST),
    [id],
  );
  const state = useSyncExternalStore(subscribeToMaterial, getMaterialSnapshot, () => EMPTY_LIST);
  const refresh = useCallback(
    () => (id ? refreshMaterialTasks(getMaterialList(id), id) : Promise.resolve()),
    [id],
  );
  return {
    ...state,
    refresh,
  };
}

const EMPTY: TaskState = { task: null, error: '', loading: false, notFound: false };
const EMPTY_LIST: MaterialTaskList = { tasks: [], error: '', loading: false };
