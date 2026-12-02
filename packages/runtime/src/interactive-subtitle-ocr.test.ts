import { expect, it, vi } from 'vitest';
import { createInteractiveSubtitleOcr } from './interactive-subtitle-ocr.js';

it('reuses the local engine, serializes trials, and never starts an aborted queued request', async () => {
  const engine = { name: 'fixture', recognize: vi.fn(async () => []), close: vi.fn() };
  const service = createInteractiveSubtitleOcr('unused', engine);
  let release: (() => void) | undefined;
  const first = service.run('local_bilingual', new AbortController().signal, async (current) => {
    expect(current).toBe(engine);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return 'first';
  });
  await Promise.resolve();
  const aborted = new AbortController();
  const operation = vi.fn(async () => 'second');
  const second = service.run('local_bilingual', aborted.signal, operation);
  aborted.abort();
  const rejection = expect(second).rejects.toThrow();
  release?.();
  expect(await first).toBe('first');
  await rejection;
  expect(operation).not.toHaveBeenCalled();
  expect(
    await service.run(
      'local_bilingual',
      new AbortController().signal,
      async (current) => current.name,
    ),
  ).toBe('fixture');
  service.close();
  expect(engine.close).toHaveBeenCalledOnce();
});
