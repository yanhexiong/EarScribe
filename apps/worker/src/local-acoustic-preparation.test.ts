import { expect, it, vi } from 'vitest';
import { startAcousticPreparation, speechAcousticCpuBudget } from './local-acoustic-preparation.js';

it('starts before text is available and waits for cancellation before releasing the task', async () => {
  let stopped = false;
  const prepareEmissions = vi.fn(
    ({ signal }: { signal?: AbortSignal }) =>
      new Promise<void>((resolve) => {
        signal?.addEventListener(
          'abort',
          () => {
            stopped = true;
            resolve();
          },
          { once: true },
        );
      }),
  );
  const work = startAcousticPreparation(
    { align: vi.fn(), prepareEmissions },
    {
      audioPath: 'audio.wav',
      mediaId: 'media',
      signal: new AbortController().signal,
      cpuThreads: 2,
      windowWorkers: 2,
    },
  );
  expect(prepareEmissions).toHaveBeenCalledOnce();
  await work.close();
  expect(stopped).toBe(true);
});

it('observes a preparation error without an unhandled rejection and leaves fallback to align', async () => {
  const error = new Error('missing model');
  const work = startAcousticPreparation(
    {
      align: vi.fn(),
      prepareEmissions: async () => {
        throw error;
      },
    },
    {
      audioPath: 'audio.wav',
      mediaId: 'media',
      signal: new AbortController().signal,
      cpuThreads: 1,
      windowWorkers: 1,
    },
  );
  expect(await work.ready()).toEqual({ ok: false, error });
  await work.close();
});

it.each([1, 2, 4, 8])('shares a total CPU budget of %i', (budget) => {
  const layout = speechAcousticCpuBudget(budget, true);
  expect(layout.recognitionThreads + layout.acousticThreads).toBe(budget);
  expect(layout.recognitionThreads).toBeGreaterThan(0);
  expect(speechAcousticCpuBudget(budget, false)).toEqual({
    recognitionThreads: budget,
    acousticThreads: 0,
  });
});
