import { expect, it, vi } from 'vitest';
import { ProviderError, parseRetryAfter } from '@listening/providers';
import { withSubtitleRetry } from './subtitle-retry.js';
it('uses four bounded jittered backoffs and honors Retry-After', async () => {
  const failure = new ProviderError('http', 'limited', {
    retryable: true,
    status: 429,
    retryAfterMs: 5000,
  });
  const operation = vi
    .fn()
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockResolvedValue('ok');
  const wait = vi.fn(async () => {});
  const retry = vi.fn();
  expect(await withSubtitleRetry(operation, { wait, random: () => 0.5, onRetry: retry })).toBe(
    'ok',
  );
  expect(wait.mock.calls.map((c) => (c as unknown[])[0])).toEqual([5000, 5000, 8000, 16000]);
  expect(retry).toHaveBeenCalledTimes(4);
  expect(parseRetryAfter('3')).toBe(3000);
  expect(parseRetryAfter('Sun, 18 Oct 2026 00:00:10 GMT', Date.parse('2026-10-18T00:00:00Z'))).toBe(
    10000,
  );
});
it('fails immediately on auth/configuration, and limits structural retries to one', async () => {
  for (const error of [
    new ProviderError('http', 'auth', { status: 401 }),
    new ProviderError('configuration', 'config'),
  ]) {
    const op = vi.fn().mockRejectedValue(error);
    await expect(withSubtitleRetry(op, { wait: async () => {} })).rejects.toThrow();
    expect(op).toHaveBeenCalledTimes(1);
  }
  const op = vi.fn().mockRejectedValue(new ProviderError('invalid_response', 'shape'));
  await expect(withSubtitleRetry(op, { wait: async () => {} })).rejects.toMatchObject({
    retryable: false,
  });
  expect(op).toHaveBeenCalledTimes(2);
});
it('exhausts a batch without triggering another whole-job retry cycle', async () => {
  const op = vi
    .fn()
    .mockRejectedValue(new ProviderError('network', 'offline', { retryable: true }));
  await expect(withSubtitleRetry(op, { wait: async () => {} })).rejects.toMatchObject({
    retryable: false,
  });
  expect(op).toHaveBeenCalledTimes(5);
});
it('never retries after cancellation, including during backoff', async () => {
  const controller = new AbortController();
  const op = vi
    .fn()
    .mockRejectedValue(new ProviderError('network', 'offline', { retryable: true }));
  await expect(
    withSubtitleRetry(op, {
      signal: controller.signal,
      onRetry: () => controller.abort(new Error('stopped')),
    }),
  ).rejects.toThrow();
  expect(op).toHaveBeenCalledTimes(1);
});

it('reports upstream 522 with checkpoint recovery guidance after exhausting retries', async () => {
  const operation = vi
    .fn()
    .mockRejectedValue(new ProviderError('http', 'upstream', { status: 522, retryable: true }));
  await expect(withSubtitleRetry(operation, { wait: async () => {} })).rejects.toMatchObject({
    message: '服务端不可达（HTTP 522），可以稍后从断点继续',
    retryable: false,
    status: 522,
  });
  expect(operation).toHaveBeenCalledTimes(5);
});
