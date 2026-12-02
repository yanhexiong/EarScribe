import { chmod, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runtime } from './runtime.js';
import { ProviderError } from '@listening/providers';
import { videoFrame, videoFrameBatch } from './video-picture.js';
import {
  previewSubtitleOcr,
  classifyOcrLines,
  RapidOcrEngine,
  type OcrLine,
  type SubtitleOcrEngine,
} from './subtitle-ocr.js';

vi.mock('./video-picture.js', () => ({ videoFrame: vi.fn(), videoFrameBatch: vi.fn() }));
let dir: string;
let runtime: Runtime;
const input = {
  region: { top: 0.5, bottom: 1, left: 0, right: 1 },
  lineFilter: 'english' as const,
  timestampsMs: [0, 250, 500],
};
beforeEach(async () => {
  vi.resetAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'listening-ocr-cache-'));
  await mkdir(join(dir, 'tmp'));
  runtime = { dir } as Runtime;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it.skipIf(process.platform === 'win32')(
  'cancelling local OCR kills its Python worker process group',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'listening-ocr-process-group-'));
    const childPidFile = join(directory, 'grandchild.pid');
    const python = join(directory, 'fake-python');
    await writeFile(
      python,
      `#!/bin/sh\nsleep 60 &\necho $! > "$LISTENING_OCR_TEST_GRANDCHILD_PID"\nwait\n`,
      { mode: 0o700 },
    );
    await chmod(python, 0o700);
    vi.stubEnv('LISTENING_OCR_PYTHON', python);
    vi.stubEnv('LISTENING_OCR_TEST_GRANDCHILD_PID', childPidFile);
    const engine = new RapidOcrEngine({ bilingual: true });
    const controller = new AbortController();
    const pending = engine.recognize('unused.jpg', controller.signal);
    try {
      let pid: number | undefined;
      for (let attempt = 0; attempt < 100 && pid === undefined; attempt += 1) {
        const raw = await readFile(childPidFile, 'utf8').catch(() => '');
        const parsed = Number(raw.trim());
        if (Number.isSafeInteger(parsed) && parsed > 0) pid = parsed;
        else await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(pid).toBeDefined();
      controller.abort(new Error('cancel process group test'));
      await expect(pending).rejects.toThrow('cancel process group test');

      let stopped = false;
      for (let attempt = 0; attempt < 100 && !stopped; attempt += 1) {
        try {
          process.kill(pid!, 0);
          const status = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
          stopped = status.split(' ')[2] === 'Z';
        } catch (error) {
          stopped = (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
        if (!stopped) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(stopped).toBe(true);
    } finally {
      engine.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

describe('subtitle crop reuse', () => {
  it('restores preview word spacing, retains the raw line and still reports actual spelling errors', async () => {
    vi.mocked(videoFrame).mockResolvedValue(Buffer.from('fixture'));
    const engine = {
      name: 'fixture',
      recognize: vi.fn(async () => [
        { text: 'Weneedmore storagge.', confidence: 0.99 },
        { text: '我们需要更多空间。', confidence: 0.99 },
      ]),
    };
    const result = await previewSubtitleOcr(runtime, 'id', { ...input, timestampsMs: [0] }, engine);
    expect(result.frames[0]?.lines[0]).toMatchObject({
      text: 'We need more storagge.',
      rawText: 'Weneedmore storagge.',
      spellingIssues: expect.arrayContaining([
        expect.objectContaining({
          original: 'storagge',
          suggestions: expect.arrayContaining(['storage']),
        }),
      ]),
    });
    expect(result.frames[0]?.lines[1]?.spellingIssues).toBeUndefined();
    expect(result.warnings.join('')).toContain('拼写');
  });
  it('bounds the per-task cache rather than retaining every frame in long videos', async () => {
    const cache = new Map<string, OcrLine[]>();
    const engine = { name: 'fixture', recognize: vi.fn(async () => []) };
    for (let batch = 0; batch < 9; batch++) {
      vi.mocked(videoFrameBatch).mockResolvedValue(
        Array.from({ length: 8 }, (_, i) => Buffer.from(`crop-${batch * 8 + i}`)),
      );
      await previewSubtitleOcr(
        runtime,
        'id',
        {
          ...input,
          timestampsMs: Array.from({ length: 8 }, (_, i) => (batch * 8 + i) * 250),
        },
        engine,
        undefined,
        false,
        { cache },
      );
    }
    expect(engine.recognize).toHaveBeenCalledTimes(72);
    expect(cache.size).toBe(64);
  });

  it('reuses identical crops across batches while retaining changed words, empty frames and timestamps', async () => {
    const cache = new Map<string, OcrLine[]>();
    const engine: SubtitleOcrEngine = {
      name: 'fixture',
      recognize: vi.fn(async (file: string) => {
        const text = await readFile(file, 'utf8');
        return text ? [{ text, confidence: 0.9 }] : [];
      }),
    };
    vi.mocked(videoFrameBatch)
      .mockResolvedValueOnce([Buffer.from('a cat'), Buffer.from('a cat'), Buffer.from('a cats')])
      .mockResolvedValueOnce([Buffer.from('a cats'), Buffer.from(''), Buffer.from('')]);
    const onFrame = vi.fn();
    const first = await previewSubtitleOcr(runtime, 'id', input, engine, undefined, false, {
      cache,
      onFrame,
    });
    const second = await previewSubtitleOcr(
      runtime,
      'id',
      { ...input, timestampsMs: [750, 1000, 1250] },
      engine,
      undefined,
      false,
      { cache, onFrame },
    );
    expect(engine.recognize).toHaveBeenCalledTimes(3);
    expect([...first.frames, ...second.frames].map((f) => f.atMs)).toEqual([
      0, 250, 500, 750, 1000, 1250,
    ]);
    expect([...first.frames, ...second.frames].map((f) => f.lines.map((l) => l.text))).toEqual([
      ['a cat'],
      ['a cat'],
      ['a cats'],
      ['a cats'],
      [],
      [],
    ]);
    expect(onFrame.mock.calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(videoFrame).not.toHaveBeenCalled();
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });

  it('keeps independent seeks for distant preview frames and returns crop images', async () => {
    vi.mocked(videoFrame).mockResolvedValue(Buffer.from('same image'));
    const engine = {
      name: 'fixture',
      recognize: vi.fn(async () => [{ text: 'Hello.', confidence: 0.9 }]),
    };
    const result = await previewSubtitleOcr(
      runtime,
      'id',
      { ...input, timestampsMs: [0, 90000] },
      engine,
    );
    expect(videoFrameBatch).not.toHaveBeenCalled();
    expect(videoFrame).toHaveBeenCalledTimes(2);
    expect(engine.recognize).toHaveBeenCalledTimes(1);
    expect(result.frames.every((f) => f.cropUrl?.startsWith('data:image/jpeg;base64,'))).toBe(true);
  });

  it('does not commit a cancelled recognition or continue to the next frame', async () => {
    const controller = new AbortController();
    const cache = new Map<string, OcrLine[]>();
    vi.mocked(videoFrameBatch).mockResolvedValue([
      Buffer.from('a'),
      Buffer.from('b'),
      Buffer.from('c'),
    ]);
    const engine = {
      name: 'fixture',
      recognize: vi.fn(async () => {
        controller.abort(new Error('Stopped'));
        return [{ text: 'Hello.', confidence: 0.9 }];
      }),
    };
    await expect(
      previewSubtitleOcr(runtime, 'id', input, engine, controller.signal, false, { cache }),
    ).rejects.toThrow('Stopped');
    expect(cache.size).toBe(0);
    expect(engine.recognize).toHaveBeenCalledTimes(1);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });
});

it('batches distinct API crops, keeps duplicate/empty timestamps and preserves API spacing', async () => {
  const crops = [Buffer.from('a'), Buffer.from('a'), Buffer.from('b')];
  vi.mocked(videoFrameBatch).mockResolvedValue(crops);
  const engine = {
    name: 'API fixture',
    restoreSpacing: false,
    recognize: vi.fn(async () => []),
    recognizeBatch: vi.fn(async () => [[{ text: 'Weneedmore storage.', confidence: null }], []]),
  };
  const cache = new Map<string, OcrLine[]>();
  const result = await previewSubtitleOcr(runtime, 'id', input, engine, undefined, false, {
    cache,
  });
  expect(engine.recognizeBatch).toHaveBeenCalledWith([crops[0], crops[2]], undefined);
  expect(engine.recognize).not.toHaveBeenCalled();
  expect(result.frames.map((f) => [f.atMs, f.lines.map((l) => l.text)])).toEqual([
    [0, ['Weneedmore storage.']],
    [250, ['Weneedmore storage.']],
    [500, []],
  ]);
  await previewSubtitleOcr(runtime, 'id', input, engine, undefined, false, { cache });
  expect(engine.recognizeBatch).toHaveBeenCalledTimes(1);
  vi.mocked(videoFrame).mockResolvedValue(crops[0]!);
  const preview = await previewSubtitleOcr(
    runtime,
    'id',
    { ...input, timestampsMs: [0] },
    engine,
    undefined,
    true,
    { cache },
  );
  expect(preview.frames[0]?.lines[0]?.text).toBe('Weneedmore storage.');
  expect(await readdir(join(dir, 'tmp'))).toEqual([]);
});
it('does not cache cancelled API batches', async () => {
  vi.mocked(videoFrameBatch).mockResolvedValue([Buffer.from('a')]);
  const controller = new AbortController();
  const cache = new Map<string, OcrLine[]>();
  const engine = {
    name: 'API fixture',
    recognize: vi.fn(async () => []),
    recognizeBatch: vi.fn(async () => {
      controller.abort(new Error('Stopped'));
      return [[]];
    }),
  };
  await expect(
    previewSubtitleOcr(
      runtime,
      'id',
      { ...input, timestampsMs: [0] },
      engine,
      controller.signal,
      false,
      { cache },
    ),
  ).rejects.toThrow('Stopped');
  expect(cache.size).toBe(0);
});

it('never retries a failed interactive preview batch', async () => {
  vi.mocked(videoFrame).mockResolvedValue(Buffer.from('crop'));
  const engine = {
    name: 'API fixture',
    recognize: vi.fn(async () => []),
    recognizeBatch: vi.fn(async () => {
      throw new ProviderError('timeout', 'upstream timeout', { retryable: true });
    }),
  };
  await expect(previewSubtitleOcr(runtime, 'id', input, engine)).rejects.toMatchObject({
    kind: 'timeout',
  });
  expect(engine.recognizeBatch).toHaveBeenCalledTimes(1);
  expect(engine.recognize).not.toHaveBeenCalled();
});

it('preserves local OCR boxes and returns same-row fragments in reading order', () => {
  const lines = classifyOcrLines(
    [
      {
        text: 'right fragment',
        confidence: 0.9,
        box: [
          [500, 5],
          [800, 5],
          [800, 35],
          [500, 35],
        ],
      },
      {
        text: 'left fragment',
        confidence: 0.9,
        box: [
          [10, 6],
          [400, 6],
          [400, 36],
          [10, 36],
        ],
      },
    ],
    'english',
  );
  expect(lines.map((l) => l.text)).toEqual(['left fragment', 'right fragment']);
  expect(lines[0]!.bounds).toEqual({ left: 10, right: 400, top: 6, bottom: 36 });
});

it('enables adaptive independent observations only for the validated English local engine', async () => {
  const { RapidOcrEngine } = await import('./subtitle-ocr.js');
  vi.stubEnv('LISTENING_OCR_DEVICE', 'cpu');
  expect(new RapidOcrEngine().keyframeThreshold).toBe(0.03);
  expect(new RapidOcrEngine().keyframeMaxReuseMs).toBeUndefined();
  expect(new RapidOcrEngine().adaptiveObservations).toBe(true);
  expect(new RapidOcrEngine({ bilingual: true }).adaptiveObservations).toBe(false);
  expect(new RapidOcrEngine({ bilingual: true })).toMatchObject({
    calibrationKind: 'local_bilingual',
    keyframeThreshold: 0.06,
    keyframeMaxReuseMs: 2500,
  });
  expect(new RapidOcrEngine({ bilingual: true }).streamKeyframes).toBe(true);
  expect(new RapidOcrEngine({ bilingual: true }).framePipelineCpu?.decodeThreads).toBeGreaterThan(
    0,
  );

  vi.stubEnv('LISTENING_OCR_DEVICE', 'cuda');
  expect(new RapidOcrEngine({ bilingual: true }).streamKeyframes).toBe(false);
  expect(new RapidOcrEngine({ bilingual: true }).framePipelineCpu).toBeUndefined();
});
