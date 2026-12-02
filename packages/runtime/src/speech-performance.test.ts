import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readSpeechPerformance, saveSpeechPerformance } from './speech-performance.js';
it('uses measured request duration only for the matching speech model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'speech-performance-'));
  try {
    expect(await readSpeechPerformance(dir, 'model-a')).toBeNull();
    await saveSpeechPerformance(dir, 'model-a', 2000, 10000);
    expect(await readSpeechPerformance(dir, 'model-a')).toBe(0.2);
    expect(await readSpeechPerformance(dir, 'model-b')).toBeNull();
    await saveSpeechPerformance(dir, 'model-a', 0, 0);
    expect(await readSpeechPerformance(dir, 'model-a')).toBe(0.2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('retains a separate measured RTF for each local model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'local-speech-performance-'));
  try {
    await saveSpeechPerformance(dir, 'local:small.en', 2100, 10000);
    await saveSpeechPerformance(dir, 'local:large-v3-turbo', 3200, 10000);
    expect(await readSpeechPerformance(dir, 'local:small.en')).toBe(0.21);
    expect(await readSpeechPerformance(dir, 'local:large-v3-turbo')).toBe(0.32);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
