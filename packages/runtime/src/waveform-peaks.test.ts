import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { computeWaveformPeaks, waveformPeaks } from './waveform-peaks.js';

afterEach(() => vi.unstubAllEnvs());
// These cancellation fixtures are executable POSIX shell-style shims, not production binaries.
const itPosixFixture = it.skipIf(process.platform === 'win32');

async function waitForFile(path: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function waitForCount(path: string, count: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(path) && readFileSync(path, 'utf8').length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${count} entries in ${path}`);
}

async function makeFakeFfmpeg(dir: string) {
  const executable = join(dir, 'fake-ffmpeg.cjs');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require('node:fs');
const index = fs.existsSync(process.env.FAKE_WAVE_STARTS) ? fs.readFileSync(process.env.FAKE_WAVE_STARTS, 'utf8').length : 0;
fs.appendFileSync(process.env.FAKE_WAVE_STARTS, 'x');
process.stdout.write(Buffer.alloc(160, 7));
setTimeout(() => {
  fs.writeFileSync(process.env.FAKE_WAVE_FINISHED + '.' + (index + 1), 'finished');
  process.exit(0);
}, 350);
`,
  );
  await chmod(executable, 0o700);
  return executable;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function synthesize(path: string) {
  // 1 s tone, 1 s silence, 0.5 s quieter tone.
  const result = spawnSync(ffmpeg.path, [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0:s=44100:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=660:duration=0.5',
    '-filter_complex',
    '[2:a]volume=0.25[q];[0:a][1:a][q]concat=n=3:v=0:a=1[a]',
    '-map',
    '[a]',
    '-c:a',
    'libmp3lame',
    '-y',
    path,
  ]);
  expect(result.status).toBe(0);
}

describe('waveform peaks', () => {
  it('streams one bucket per 10 ms and scales the loudest bucket to 255', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'listening-wave-'));
    try {
      const path = join(dir, 'a.mp3');
      synthesize(path);
      const result = await computeWaveformPeaks(path);
      expect(result.peaksPerSecond).toBe(100);
      expect(Math.abs(result.durationMs - 2500)).toBeLessThan(80);
      expect(Math.abs(result.peaks.length - 250)).toBeLessThanOrEqual(8);
      expect(Math.max(...result.peaks)).toBe(255);
      expect(Math.max(...result.peaks.slice(130, 190))).toBeLessThan(5);
      const quiet = Math.max(...result.peaks.slice(210, 240));
      expect(quiet).toBeGreaterThan(40);
      expect(quiet).toBeLessThan(110);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caches by content hash and shares concurrent computations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'listening-wave-'));
    try {
      mkdirSync(join(dir, 'media'));
      synthesize(join(dir, 'media', 'a.mp3'));
      const sha256 = createHash('sha256')
        .update(readFileSync(join(dir, 'media', 'a.mp3')))
        .digest('hex');
      const media = { filename: 'a.mp3', sha256 };
      const [first, second] = await Promise.all([
        waveformPeaks(dir, media),
        waveformPeaks(dir, media),
      ]);
      expect(second).toBe(first);
      expect(readdirSync(join(dir, 'media', 'waveforms'))).toEqual([sha256 + '.v1.json']);
      rmSync(join(dir, 'media', 'a.mp3'));
      expect(await waveformPeaks(dir, media)).toEqual(first);
      await expect(waveformPeaks(dir, { filename: 'a.mp3', sha256: '../x' })).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports FFmpeg failures', async () => {
    await expect(computeWaveformPeaks('/nonexistent/listening.mp3')).rejects.toThrow(
      '波形计算失败',
    );
  });

  itPosixFixture('keeps shared decoding alive when one consumer cancels', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'listening-wave-cancel-'));
    try {
      mkdirSync(join(dir, 'media'));
      const starts = join(dir, 'starts');
      const finished = join(dir, 'finished');
      const executable = await makeFakeFfmpeg(dir);
      vi.stubEnv('FAKE_WAVE_STARTS', starts);
      vi.stubEnv('FAKE_WAVE_FINISHED', finished);
      const media = { filename: 'a.mp3', sha256: 'a'.repeat(64) };
      const firstController = new AbortController();
      const secondController = new AbortController();
      const first = waveformPeaks(dir, media, {
        ffmpegPath: executable,
        signal: firstController.signal,
      });
      const second = waveformPeaks(dir, media, {
        ffmpegPath: executable,
        signal: secondController.signal,
      });
      const firstRejected = expect(first).rejects.toThrow('first consumer left');
      await waitForFile(starts);
      await delay(30);
      firstController.abort(new Error('first consumer left'));
      await firstRejected;
      await expect(second).resolves.toMatchObject({ peaksPerSecond: 100, peaks: [255] });
      expect(readFileSync(starts, 'utf8')).toBe('x');
      expect(existsSync(finished + '.1')).toBe(true);
      expect(readdirSync(join(dir, 'media', 'waveforms'))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  itPosixFixture('releases cancelled shared decoding and allows a fresh request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'listening-wave-cancel-'));
    try {
      mkdirSync(join(dir, 'media'));
      const starts = join(dir, 'starts');
      const finished = join(dir, 'finished');
      const executable = await makeFakeFfmpeg(dir);
      vi.stubEnv('FAKE_WAVE_STARTS', starts);
      vi.stubEnv('FAKE_WAVE_FINISHED', finished);
      const media = { filename: 'a.mp3', sha256: 'b'.repeat(64) };
      const firstController = new AbortController();
      const secondController = new AbortController();
      const first = waveformPeaks(dir, media, {
        ffmpegPath: executable,
        signal: firstController.signal,
      });
      const second = waveformPeaks(dir, media, {
        ffmpegPath: executable,
        signal: secondController.signal,
      });
      const rejected = Promise.all([
        expect(first).rejects.toThrow('first consumer left'),
        expect(second).rejects.toThrow('second consumer left'),
      ]);
      await waitForFile(starts);
      await delay(30);
      firstController.abort(new Error('first consumer left'));
      secondController.abort(new Error('second consumer left'));
      await rejected;
      const fresh = waveformPeaks(dir, media, { ffmpegPath: executable });
      await waitForCount(starts, 2);
      await expect(fresh).resolves.toMatchObject({ peaksPerSecond: 100, peaks: [255] });
      expect(readFileSync(starts, 'utf8')).toBe('xx');
      expect(existsSync(finished + '.1')).toBe(false);
      expect(existsSync(finished + '.2')).toBe(true);
      expect(readdirSync(join(dir, 'media', 'waveforms'))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
