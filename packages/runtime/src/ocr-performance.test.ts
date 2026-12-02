import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  decodeOcrPerformance,
  readSubtitleOcrPerformance,
  saveSubtitleOcrPerformance,
} from './ocr-performance.js';

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  availableParallelism: () => 8,
}));

afterEach(() => vi.unstubAllEnvs());

it('keeps measured calibration separate by engine and rejects malformed measurements', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-performance-'));
  try {
    expect(await readSubtitleOcrPerformance(dir)).toBeNull();
    const value = {
      engine: 'local_bilingual' as const,
      secondsPerFrame: 0.15,
      skipRatio: 0.8,
      sampledFrames: 100,
      observedAt: '2026-10-31T00:00:00.000Z',
    };
    await saveSubtitleOcrPerformance(dir, value);
    expect(await readSubtitleOcrPerformance(dir)).toEqual(value);
    expect(await readSubtitleOcrPerformance(dir, 'local_english')).toBeNull();
    for (const invalid of [
      { ...value, secondsPerFrame: 0 },
      { ...value, skipRatio: 2 },
      { ...value, sampledFrames: -1 },
      { ...value, engine: '../../escape' },
    ])
      expect(decodeOcrPerformance(invalid)).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('ignores prior local rates and rates measured with a different worker budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-performance-version-'));
  try {
    const value = {
      engine: 'local_bilingual' as const,
      secondsPerFrame: 0.15,
      skipRatio: 0.8,
      sampledFrames: 100,
      observedAt: '2026-10-31T00:00:00.000Z',
    };
    const legacy = join(dir, 'ocr-performance', 'local_bilingual.json');
    await mkdir(join(dir, 'ocr-performance'), { recursive: true });
    await writeFile(legacy, JSON.stringify(value));
    vi.stubEnv('LISTENING_OCR_CPU_THREADS', '8');
    vi.stubEnv('LISTENING_OCR_WORKERS', '4');
    await writeFile(
      join(dir, 'ocr-performance', 'local_bilingual-cpu-v2-b8-w4-t2.json'),
      JSON.stringify(value),
    );
    expect(await readSubtitleOcrPerformance(dir)).toBeNull();
    await writeFile(
      join(dir, 'ocr-performance', 'local_bilingual-cpu-v3-b8-w4-t2.json'),
      JSON.stringify(value),
    );
    expect(await readSubtitleOcrPerformance(dir)).toBeNull();
    await saveSubtitleOcrPerformance(dir, value);
    expect(await readSubtitleOcrPerformance(dir)).toEqual(value);

    vi.stubEnv('LISTENING_OCR_WORKERS', '2');
    expect(await readSubtitleOcrPerformance(dir)).toBeNull();

    vi.stubEnv('LISTENING_OCR_DEVICE', 'cuda');
    vi.stubEnv('LISTENING_OCR_WORKERS', '4');
    const cudaValue = { ...value, sampledFrames: 77 };
    await writeFile(
      join(dir, 'ocr-performance', 'local_bilingual-cpu-v3-b8-w4-t2.json'),
      JSON.stringify(cudaValue),
    );
    expect(await readSubtitleOcrPerformance(dir)).toEqual(cudaValue);
    vi.stubEnv('LISTENING_OCR_DEVICE', 'cpu');
    expect(await readSubtitleOcrPerformance(dir)).toEqual(value);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
