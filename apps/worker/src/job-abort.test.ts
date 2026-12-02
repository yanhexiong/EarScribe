import { expect, it, vi } from 'vitest';
import { withJobAbort } from './job-abort.js';

it('aborts provider work on cancellation and never accepts a cancelled result', async () => {
  vi.useFakeTimers();
  try {
    let active = true;
    const stopped = new Error('任务已取消');
    const pending = withJobAbort(
      () => {
        if (!active) throw stopped;
      },
      (signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const rejected = expect(pending).rejects.toBe(stopped);
    active = false;
    await vi.advanceTimersByTimeAsync(250);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
