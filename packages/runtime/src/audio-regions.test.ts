import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectAudioRegions,
  detectSpeechPauses,
  parseSilenceIntervals,
  type AudioRegionCommandRunner,
} from './audio-regions.js';

const directories: string[] = [];

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-audio-regions-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('parseSilenceIntervals', () => {
  it('parses complete, leading, trailing, and overlapping detector reports as clamped intervals', () => {
    const intervals = parseSilenceIntervals(
      [
        'silence_start: -0.2',
        'silence_end: 2.5 | silence_duration: 2.7',
        'silence_start: 2.4',
        'silence_end: 4.0 | silence_duration: 1.6',
        'silence_start: 8.5',
      ].join('\n'),
      10000,
    );
    expect(intervals).toEqual([
      { startMs: 0, endMs: 4000 },
      { startMs: 8500, endMs: 10000 },
    ]);
  });

  it('ignores malformed, reversed, out-of-range, and empty intervals', () => {
    const intervals = parseSilenceIntervals(
      [
        'silence_start: 4.0',
        'silence_end: 3.0 | silence_duration: 1.0',
        'silence_start: 11.0',
        'silence_end: 12.0 | silence_duration: 1.0',
        'silence_start: nope',
        'silence_end: 1.0 | silence_duration: nope',
      ].join('\n'),
      10000,
    );
    expect(intervals).toEqual([]);
    expect(parseSilenceIntervals('silence_start: 0.0', 0)).toEqual([]);
  });
});

describe('detectAudioRegions', () => {
  it('uses the configured detector, absolute original timeline, padding, and task progress callback', async () => {
    const seen: { binary?: string; args?: readonly string[]; timeout?: number } = {};
    const runner: AudioRegionCommandRunner = async (binary, args, timeoutMs, _signal, progress) => {
      seen.binary = binary;
      seen.args = args;
      seen.timeout = timeoutMs;
      progress?.(5000);
      return {
        stdout: '',
        stderr: 'silence_start: 1.0\nsilence_end: 4.0 | silence_duration: 3.0',
      };
    };
    const progress = vi.fn();
    const report = await detectAudioRegions(
      { mediaId: 'media-1', audioPath: '/media/source.mp4', durationMs: 8000 },
      {
        ffmpegPath: '/fixed/ffmpeg',
        runner,
        onProgress: progress,
        now: () => new Date('2026-09-30T00:00:00.000Z'),
        createId: () => 'region-1',
      },
    );

    expect(seen.binary).toBe('/fixed/ffmpeg');
    expect(seen.args).toEqual([
      '-hide_banner',
      '-nostdin',
      '-v',
      'info',
      '-i',
      '/media/source.mp4',
      '-map',
      '0:a:0',
      '-af',
      'silencedetect=noise=-40dB:d=3',
      '-progress',
      'pipe:1',
      '-nostats',
      '-f',
      'null',
      '-',
    ]);
    expect(seen.timeout).toBe(15 * 60 * 1000);
    expect(report).toMatchObject({
      mediaId: 'media-1',
      durationMs: 8000,
      version: 0,
      detectedAt: '2026-09-30T00:00:00.000Z',
      settings: {
        algorithm: 'ffmpeg-silencedetect',
        noiseDb: -40,
        minimumSilenceMs: 3000,
        paddingMs: 200,
      },
      regions: [
        {
          id: 'region-1',
          startMs: 1200,
          endMs: 3800,
          kind: 'silence',
          action: 'skip',
          origin: 'detected',
          label: null,
        },
      ],
    });
    expect(progress.mock.calls).toEqual([
      [{ stage: 'starting', progress: 0, processedMs: 0, durationMs: 8000 }],
      [{ stage: 'scanning', progress: 0.625, processedMs: 5000, durationMs: 8000 }],
      [{ stage: 'complete', progress: 1, processedMs: 8000, durationMs: 8000 }],
    ]);
  });

  it('retains speech beside silence and drops intervals too short after boundary padding', async () => {
    const runner: AudioRegionCommandRunner = async () => ({
      stdout: '',
      stderr:
        'silence_start: 0.0\nsilence_end: 3.0 | silence_duration: 3.0\n' +
        'silence_start: 3.3\nsilence_end: 7.0 | silence_duration: 3.7',
    });
    const report = await detectAudioRegions(
      { mediaId: 'media-1', audioPath: '/media/source.mp3', durationMs: 8000 },
      { runner, paddingMs: 200, createId: () => 'region' },
    );
    expect(report.regions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 2800],
      [3500, 6800],
    ]);
    expect(report.regions[0]!.endMs).toBeLessThanOrEqual(report.regions[1]!.startMs);
  });

  it('keeps media edges intact for leading, trailing, and fully silent recordings', async () => {
    const runner: AudioRegionCommandRunner = async () => ({
      stdout: '',
      stderr: 'silence_start: 0.0\nsilence_end: 10.0 | silence_duration: 10.0',
    });
    const fullReport = await detectAudioRegions(
      { mediaId: 'm', audioPath: '/media/full-silence.wav', durationMs: 10000 },
      { runner, createId: () => 'full' },
    );
    expect(fullReport.regions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 10000]]);

    const edgeRunner: AudioRegionCommandRunner = async () => ({
      stdout: '',
      stderr:
        'silence_start: 0.0\nsilence_end: 3.0 | silence_duration: 3.0\n' +
        'silence_start: 7.0\nsilence_end: 10.0 | silence_duration: 3.0',
    });
    const edgeReport = await detectAudioRegions(
      { mediaId: 'm', audioPath: '/media/edge-silence.wav', durationMs: 10000 },
      { runner: edgeRunner, createId: () => 'edge' },
    );
    expect(edgeReport.regions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 2800],
      [7200, 10000],
    ]);
  });

  it('drops a short interior silence when padding leaves no safe skip range', async () => {
    const runner: AudioRegionCommandRunner = async () => ({
      stdout: '',
      stderr: 'silence_start: 2.0\nsilence_end: 2.3 | silence_duration: 0.3',
    });
    const report = await detectAudioRegions(
      { mediaId: 'm', audioPath: '/media/short.wav', durationMs: 5000 },
      { runner, minimumSilenceMs: 1000, paddingMs: 200, createId: () => 'short' },
    );
    expect(report.regions).toEqual([]);
  });

  it('detects a real tone followed by silence through the installed FFmpeg build', async () => {
    const directory = await makeDirectory();
    const audioPath = join(directory, 'tone-silence-tone.wav');
    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0:s=44100:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:duration=1',
      '-filter_complex',
      '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map',
      '[a]',
      '-c:a',
      'pcm_s16le',
      '-y',
      audioPath,
    ]);

    const report = await detectAudioRegions(
      {
        mediaId: 'fixture-media',
        audioPath,
        durationMs: 6000,
      },
      { ffmpegPath: ffmpeg.path },
    );
    expect(report.regions).toHaveLength(1);
    expect(report.regions[0]).toMatchObject({
      startMs: expect.any(Number),
      endMs: expect.any(Number),
      kind: 'silence',
      action: 'skip',
    });
    expect(report.regions[0]!.startMs).toBeGreaterThanOrEqual(1000);
    expect(report.regions[0]!.startMs).toBeLessThanOrEqual(1300);
    expect(report.regions[0]!.endMs).toBeGreaterThanOrEqual(4700);
    expect(report.regions[0]!.endMs).toBeLessThanOrEqual(5000);
  });

  it('honors aborts before starting FFmpeg and rejects unsafe detector parameters', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    const runner = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const input = { mediaId: 'm', audioPath: '/media/a.wav', durationMs: 10000 };
    await expect(detectAudioRegions(input, { signal: controller.signal, runner })).rejects.toThrow(
      'stopped',
    );
    expect(runner).not.toHaveBeenCalled();
    await expect(detectAudioRegions(input, { noiseDb: 5, runner })).rejects.toThrow();
    await expect(detectAudioRegions(input, { minimumSilenceMs: 500, runner })).rejects.toThrow();
    await expect(
      detectAudioRegions(input, { minimumSilenceMs: 1000, paddingMs: 500, runner }),
    ).rejects.toThrow();
    await expect(detectAudioRegions(input, { paddingMs: -1, runner })).rejects.toThrow();
  });
});

describe('detectSpeechPauses', () => {
  it('uses short-pause defaults, accepts the 100 ms minimum, and keeps skip-region validation unchanged', async () => {
    const seenArgs: string[][] = [];
    const runner: AudioRegionCommandRunner = async (_binary, args) => {
      seenArgs.push([...args]);
      return {
        stdout: '',
        stderr: 'silence_start: 0.4\nsilence_end: 0.9 | silence_duration: 0.5',
      };
    };
    const input = { mediaId: 'm', audioPath: '/media/pauses.wav', durationMs: 2000 };
    const pauses = await detectSpeechPauses(input, { runner });
    expect(pauses).toEqual([{ startMs: 400, endMs: 900 }]);
    expect(seenArgs[0]).toContain('silencedetect=noise=-35dB:d=0.35');

    await expect(detectSpeechPauses(input, { minimumSilenceMs: 99, runner })).rejects.toThrow(
      '100 和 60000 毫秒',
    );
    await expect(detectAudioRegions(input, { minimumSilenceMs: 500, runner })).rejects.toThrow(
      '1000 和 60000 毫秒',
    );

    const shortPause = await detectSpeechPauses(input, {
      minimumSilenceMs: 100,
      runner: async () => ({
        stdout: '',
        stderr: 'silence_start: 0.4\nsilence_end: 0.55 | silence_duration: 0.15',
      }),
    });
    expect(shortPause).toEqual([{ startMs: 400, endMs: 550 }]);
  });

  it('detects a real 500 ms pause between tones with the installed FFmpeg build', async () => {
    const directory = await makeDirectory();
    const audioPath = join(directory, 'tone-short-pause-tone.wav');
    await runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=0.75',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0:s=44100:d=0.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:duration=0.75',
      '-filter_complex',
      '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map',
      '[a]',
      '-c:a',
      'pcm_s16le',
      '-y',
      audioPath,
    ]);

    const pauses = await detectSpeechPauses(
      { mediaId: 'fixture-media', audioPath, durationMs: 2000 },
      { ffmpegPath: ffmpeg.path },
    );
    expect(pauses).toHaveLength(1);
    expect(pauses[0]!.startMs).toBeGreaterThanOrEqual(650);
    expect(pauses[0]!.startMs).toBeLessThanOrEqual(850);
    expect(pauses[0]!.endMs).toBeGreaterThanOrEqual(1150);
    expect(pauses[0]!.endMs).toBeLessThanOrEqual(1350);
    expect(pauses[0]).not.toHaveProperty('action');
  });
});

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg.path, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      errors = (errors + chunk).slice(-2000);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg fixture generation failed (${code ?? 'unknown'}): ${errors}`));
    });
  });
}
