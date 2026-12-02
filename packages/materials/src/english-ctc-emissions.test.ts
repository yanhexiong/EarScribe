import { afterEach, expect, it, vi } from 'vitest';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createEnglishCtcAligner } from './english-ctc.js';
import {
  CTC_EMISSIONS_MAX_BYTES,
  ctcEmissionsIdentity,
  ctcAudioCachePath,
  ensureCtcEmissions,
  ctcEmissionFrameRange,
  pruneCtcEmissions,
  removeEnglishCtcEmissionsForMedia,
} from './english-ctc-emissions.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const modelSha256 = sha('ctc model');
const fakeArchive = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03]);

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), 'ctc-emissions-'));
  dirs.push(dataDir);
  const audioPath = join(dataDir, 'audio.wav');
  await writeFile(audioPath, 'fixed audio fixture');
  const runProcess = vi.fn(
    async (
      _command: string,
      _args: string[],
      input: unknown,
      _options: { signal?: AbortSignal },
    ) => {
      if (typeof input !== 'object' || input === null || !('outputPath' in input))
        throw new Error('missing emissions output path');
      if (typeof input.outputPath !== 'string') throw new Error('invalid output path');
      await writeFile(input.outputPath, fakeArchive);
      return { frameCount: 2, sampleCount: 320, inputName: 'audio' };
    },
  );
  const options = {
    dataDir,
    modelPath: join(dataDir, 'model.onnx'),
    modelSha256,
    python: '/usr/bin/python3',
    scriptPath: '/repo/scripts/english-ctc-runtime.py',
  };
  return { dataDir, audioPath, options, runProcess };
}

it('keys emissions by content, model, and window settings', () => {
  const input = { audioSha256: sha('audio'), modelSha256 };
  expect(ctcEmissionsIdentity(input)).toBe(ctcEmissionsIdentity(input));
  expect(ctcEmissionsIdentity(input)).not.toBe(
    ctcEmissionsIdentity({ ...input, normalizeInput: true }),
  );
  expect(() => ctcEmissionsIdentity({ ...input, modelSha256: 'not-a-hash' })).toThrow('SHA256');
});

it('maps partial alignment ranges onto the existing absolute 20 ms feature grid', () => {
  expect(ctcEmissionFrameRange({ startMs: 0, endMs: 2000 }, 100)).toEqual({
    startFrame: 0,
    endFrame: 100,
  });
  expect(ctcEmissionFrameRange({ startMs: 101, endMs: 251 }, 100)).toEqual({
    startFrame: 5,
    endFrame: 13,
  });
  expect(ctcEmissionFrameRange({ startMs: 0, endMs: 20 }, 100)).toEqual({
    startFrame: 0,
    endFrame: 1,
  });
  expect(() => ctcEmissionFrameRange({ startMs: 20, endMs: 20 }, 100)).toThrow('范围');
});

it('reuses a verified cache and recomputes when the cached bytes change', async () => {
  const { dataDir, audioPath, options, runProcess } = await setup();
  const request = { audioPath, mediaId: 'media-a', cpuThreads: 2, windowWorkers: 2 };
  const first = await ensureCtcEmissions(request, options, runProcess);
  expect(await readFile(first)).toEqual(fakeArchive);
  expect(runProcess).toHaveBeenCalledTimes(1);
  expect(runProcess.mock.calls[0]?.[2]).toMatchObject({
    workers: 2,
    intraThreads: 1,
    cpuThreads: 2,
  });

  expect(await ensureCtcEmissions(request, options, runProcess)).toBe(first);
  expect(runProcess).toHaveBeenCalledTimes(1);

  await appendFile(first, 'corrupt');
  expect(await ensureCtcEmissions(request, options, runProcess)).toBe(first);
  expect(runProcess).toHaveBeenCalledTimes(2);
  expect(await readFile(first)).toEqual(fakeArchive);
});

it('removes audio emissions on last media owner and retains shared content until then', async () => {
  const { dataDir, audioPath, options, runProcess } = await setup();
  const first = await ensureCtcEmissions({ audioPath, mediaId: 'media-a' }, options, runProcess);
  const same = await ensureCtcEmissions({ audioPath, mediaId: 'media-b' }, options, runProcess);
  expect(same).toBe(first);
  removeEnglishCtcEmissionsForMedia(dataDir, 'media-a');
  await expect(readFile(first)).resolves.toEqual(fakeArchive);
  removeEnglishCtcEmissionsForMedia(dataDir, 'media-b');
  await expect(readFile(first)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('probes verified audio cache without launching a model process and rejects corruption', async () => {
  const { dataDir, audioPath, options, runProcess } = await setup();
  const request = { audioPath, mediaId: 'media-probe' };
  const cachePath = await ensureCtcEmissions(request, options, runProcess);
  const aligner = createEnglishCtcAligner({
    dataDir,
    cacheDir: dataDir,
    modelSha256,
    python: join(dataDir, 'missing-python'),
  });
  if (!aligner.hasPreparedEmissions) throw new Error('CTC cache probe is missing');

  await expect(aligner.hasPreparedEmissions(request)).resolves.toBe(true);
  expect(runProcess).toHaveBeenCalledTimes(1);

  await appendFile(cachePath, 'corrupt');
  await expect(aligner.hasPreparedEmissions(request)).resolves.toBe(false);
  expect(runProcess).toHaveBeenCalledTimes(1);
  await expect(readFile(cachePath)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves abort while hashing an emissions-cache probe', async () => {
  const { dataDir, audioPath } = await setup();
  const aligner = createEnglishCtcAligner({ dataDir, modelSha256 });
  const controller = new AbortController();
  controller.abort();
  if (!aligner.hasPreparedEmissions) throw new Error('CTC cache probe is missing');
  await expect(
    aligner.hasPreparedEmissions({ audioPath, signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('evicts least recently used emissions until the configured byte budget is met', async () => {
  const { dataDir, audioPath, options, runProcess } = await setup();
  const older = await ensureCtcEmissions({ audioPath }, options, runProcess);
  const secondAudio = join(dataDir, 'second.wav');
  await writeFile(secondAudio, 'other audio fixture');
  const newer = await ensureCtcEmissions({ audioPath: secondAudio }, options, runProcess);
  const now = new Date();
  const old = new Date(now.getTime() - 60_000);
  await utimes(older, old, old);
  await pruneCtcEmissions(dataDir, fakeArchive.length);
  await expect(readFile(older)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(newer)).resolves.toEqual(fakeArchive);
  const files = (await readdir(join(dataDir, 'ctc-emissions'))).filter((name) =>
    name.endsWith('.npz'),
  );
  expect(files).toHaveLength(1);
  expect(fakeArchive.length).toBeLessThanOrEqual(CTC_EMISSIONS_MAX_BYTES);
});

it('includes canonical full-track WAVs in the shared cache size limit', async () => {
  const { dataDir } = await setup();
  const path = ctcAudioCachePath(dataDir, 'media-cache-limit', sha('source audio'));
  await mkdir(join(dataDir, 'ctc-emissions', 'audio'), { recursive: true });
  await writeFile(path, Buffer.alloc(128));
  const now = new Date();
  const old = new Date(now.getTime() - 60_000);
  await utimes(path, old, old);

  await pruneCtcEmissions(dataDir, 64);
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});
