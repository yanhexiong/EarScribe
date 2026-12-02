// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '@listening/contracts';
import { taskApi, TaskApiFailure } from '../../api/task-api';
import { useMaterialTasks, useTask } from './use-task';

function TaskProbe({ id }: { id: string }) {
  const state = useTask(id);
  return createElement(
    'output',
    null,
    state.notFound ? 'not-found' : (state.task?.status ?? 'loading'),
  );
}

function MaterialTaskProbe({ id }: { id: string }) {
  const state = useMaterialTasks(id);
  return createElement('output', null, state.loading ? 'loading' : String(state.tasks.length));
}

function taskSummary(id: string): TaskSummary {
  return {
    id,
    type: 'align',
    status: 'queued',
    stage: '排队中',
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { materialId: 'material-a' },
    checkpointSummary: {},
  };
}

let container: HTMLDivElement;
let root: Root;
let rootMounted = false;

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  rootMounted = true;
});

afterEach(async () => {
  if (rootMounted) await act(async () => root.unmount());
  rootMounted = false;
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('shared task subscriptions', () => {
  it('deduplicates subscribers and removes the exact visibility handler', async () => {
    const summary = taskSummary('task-shared');
    const getSummary = vi.spyOn(taskApi, 'getSummary').mockResolvedValue(summary);
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');

    await act(async () => {
      root.render(
        createElement(
          'div',
          null,
          createElement(TaskProbe, { id: summary.id }),
          createElement(TaskProbe, { id: summary.id }),
        ),
      );
    });

    expect(getSummary).toHaveBeenCalledTimes(1);
    const addedHandler = addListener.mock.calls.find(([type]) => type === 'visibilitychange')?.[1];

    await act(async () => root.unmount());
    rootMounted = false;

    const removedHandler = removeListener.mock.calls.find(
      ([type]) => type === 'visibilitychange',
    )?.[1];
    expect(addedHandler).toBeDefined();
    expect(removedHandler).toBe(addedHandler);
  });

  it('does not keep polling a missing task after a 404', async () => {
    const getSummary = vi
      .spyOn(taskApi, 'getSummary')
      .mockRejectedValue(new TaskApiFailure('任务不存在', 404));

    await act(async () => {
      root.render(createElement(TaskProbe, { id: 'task-missing' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('not-found');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getSummary).toHaveBeenCalledTimes(1);
  });

  it('deduplicates material task list subscribers and removes the exact visibility handler', async () => {
    const list = vi.spyOn(taskApi, 'list').mockResolvedValue([]);
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');

    await act(async () => {
      root.render(
        createElement(
          'div',
          null,
          createElement(MaterialTaskProbe, { id: 'material-shared' }),
          createElement(MaterialTaskProbe, { id: 'material-shared' }),
        ),
      );
    });

    expect(list).toHaveBeenCalledTimes(1);
    const addedHandler = addListener.mock.calls.find(([type]) => type === 'visibilitychange')?.[1];

    await act(async () => root.unmount());
    rootMounted = false;

    const removedHandler = removeListener.mock.calls.find(
      ([type]) => type === 'visibilitychange',
    )?.[1];
    expect(addedHandler).toBeDefined();
    expect(removedHandler).toBe(addedHandler);
  });
});
