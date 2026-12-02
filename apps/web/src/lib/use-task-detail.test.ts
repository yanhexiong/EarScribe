// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, TaskSummary } from '@listening/contracts';
import { useTaskDetail, type TaskDetailState } from './use-task-detail';

const at = '2026-10-29T10:00:00.000Z';
const originalFetch = globalThis.fetch;

function summary(id: string, updatedAt = at): TaskSummary {
  return {
    id,
    type: 'generate',
    status: 'succeeded',
    stage: '完成',
    createdAt: at,
    updatedAt,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: {},
    checkpointSummary: {},
  };
}

function detail(id: string, updatedAt = at): TaskDetail {
  return {
    id,
    type: 'generate',
    status: 'succeeded',
    stage: '完成',
    input: {},
    output: { exerciseVersionId: 'exercise-' + id },
    createdAt: at,
    updatedAt,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

function ok(value: TaskDetail) {
  return new Response(JSON.stringify({ data: value }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function failed(message: string) {
  return new Response(JSON.stringify({ error: { code: 'temporary', message } }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

type HarnessProps = { task: TaskSummary | null; enabled?: boolean };
let currentState: TaskDetailState;
let retryDetail: () => void;

function Harness({ task, enabled = true }: HarnessProps) {
  const resource = useTaskDetail(task, { enabled });
  currentState = resource.state;
  retryDetail = resource.retry;
  return null;
}

function responseFor(task: TaskSummary, strictMode = false, enabled = true) {
  const child = createElement(Harness, { task, enabled });
  return strictMode ? createElement(StrictMode, null, child) : child;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useTaskDetail', () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;
    currentState = { status: 'idle' };
    retryDetail = () => undefined;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    host.remove();
    vi.restoreAllMocks();
  });

  it('starts one request under StrictMode and reuses a loaded result for the same version', async () => {
    const request = deferred<Response>();
    fetchMock.mockImplementation(() => request.promise);

    await act(async () => {
      root.render(responseFor(summary('task-a'), true));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(currentState.status).toBe('loading');

    await act(async () => {
      request.resolve(ok(detail('task-a')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-a' } });

    await act(async () => {
      root.render(responseFor(summary('task-a'), true));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-a' } });
  });

  it('aborts on unmount and reloads the same version after remount', async () => {
    const requests = [deferred<Response>(), deferred<Response>()];
    let requestIndex = 0;
    fetchMock.mockImplementation(() => requests[requestIndex++]!.promise);

    await act(async () => {
      root.render(responseFor(summary('task-a')));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstSignal = fetchMock.mock.calls[0]?.[1]?.signal;

    await act(async () => root.unmount());
    expect(firstSignal?.aborted).toBe(true);

    root = createRoot(host);
    await act(async () => {
      root.render(responseFor(summary('task-a')));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      requests[0]!.resolve(ok(detail('task-a')));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState.status).toBe('loading');

    await act(async () => {
      requests[1]!.resolve(ok(detail('task-a')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-a' } });
  });

  it('keeps task B when task A responds later', async () => {
    const requests: Array<ReturnType<typeof deferred<Response>>> = [];
    fetchMock.mockImplementation(() => {
      const request = deferred<Response>();
      requests.push(request);
      return request.promise;
    });

    await act(async () => {
      root.render(responseFor(summary('task-a')));
      await Promise.resolve();
    });
    await act(async () => {
      root.render(responseFor(summary('task-b')));
      await Promise.resolve();
    });
    expect(requests).toHaveLength(2);

    await act(async () => {
      requests[1]!.resolve(ok(detail('task-b')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-b' } });

    await act(async () => {
      requests[0]!.resolve(ok(detail('task-a')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-b' } });
  });

  it('reloads a changed version of the same task and ignores the older version response', async () => {
    const older = deferred<Response>();
    const newer = deferred<Response>();
    let call = 0;
    fetchMock.mockImplementation(() => (call++ === 0 ? older.promise : newer.promise));

    await act(async () => {
      root.render(responseFor(summary('task-a', '2026-10-29T10:00:00.000Z')));
      await Promise.resolve();
    });
    await act(async () => {
      root.render(responseFor(summary('task-a', '2026-10-29T10:00:05.000Z')));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      newer.resolve(ok(detail('task-a', '2026-10-29T10:00:05.000Z')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({
      status: 'loaded',
      detail: { id: 'task-a', updatedAt: '2026-10-29T10:00:05.000Z' },
    });

    await act(async () => {
      older.resolve(ok(detail('task-a', '2026-10-29T10:00:00.000Z')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({
      status: 'loaded',
      detail: { id: 'task-a', updatedAt: '2026-10-29T10:00:05.000Z' },
    });
  });

  it('exposes detail failures and retries the same version on request', async () => {
    fetchMock
      .mockResolvedValueOnce(failed('详情暂时不可用'))
      .mockResolvedValueOnce(ok(detail('task-a')));

    await act(async () => {
      root.render(responseFor(summary('task-a')));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(currentState).toMatchObject({ status: 'error', message: '详情暂时不可用' });

    await act(async () => {
      retryDetail();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(currentState).toMatchObject({ status: 'loaded', detail: { id: 'task-a' } });
  });
});
