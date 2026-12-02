import type { TaskDetail, TaskSummary } from '@listening/contracts';
import { defaultTransport } from './connection';
export { ApiFailure as TaskApiFailure } from './transport';

const requestTask = <T>(path: string, init: RequestInit = {}) =>
  defaultTransport.request<T>(path, { ...init, requireEnvelope: true });

function json(method: string, value?: unknown): RequestInit {
  return { method, ...(value === undefined ? {} : { body: JSON.stringify(value) }) };
}

export const taskApi = {
  async list(signal?: AbortSignal): Promise<TaskSummary[]> {
    return requestTask<TaskSummary[]>('/jobs', { signal });
  },
  getSummary(id: string, signal?: AbortSignal) {
    return requestTask<TaskSummary>('/jobs/' + encodeURIComponent(id) + '?view=summary', {
      signal,
    });
  },
  get(id: string, signal?: AbortSignal) {
    return requestTask<TaskDetail>('/jobs/' + encodeURIComponent(id), { signal });
  },
  start(id: string) {
    return requestTask<TaskDetail>('/jobs/' + encodeURIComponent(id) + '/start', json('POST'));
  },
  updateInput(id: string, input: Record<string, unknown>, expectedVersion: number) {
    return requestTask<TaskDetail>(
      '/jobs/' + encodeURIComponent(id) + '/input',
      json('PUT', { input, expectedVersion }),
    );
  },
  restart(id: string, input?: Record<string, unknown>, expectedVersion?: number) {
    return requestTask<TaskDetail>(
      '/jobs/' + encodeURIComponent(id) + '/restart',
      json('POST', {
        ...(input ? { input } : {}),
        ...(expectedVersion ? { expectedVersion } : {}),
      }),
    );
  },
  stop(id: string) {
    return requestTask<TaskDetail>('/jobs/' + encodeURIComponent(id) + '/stop', json('POST'));
  },
  retry(id: string) {
    return requestTask<TaskDetail>('/jobs/' + encodeURIComponent(id) + '/retry', json('POST'));
  },
  async remove(id: string) {
    return requestTask<{ deleted: boolean }>('/jobs/' + encodeURIComponent(id), {
      method: 'DELETE',
    });
  },
  clearCompleted() {
    return requestTask<{ deleted: number }>('/jobs/completed', { method: 'DELETE' });
  },
};
