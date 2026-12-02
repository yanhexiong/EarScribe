import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

import { prepareImportedAudio } from './imported-audio.js';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
}

afterEach(() => {
  spawnMock.mockReset();
  vi.unstubAllEnvs();
});

it('waits for the killed transcoder to close before removing its partial output', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'listening-import-audio-close-'));
  await mkdir(join(directory, 'tmp'));
  const input = join(directory, 'source.wav');
  await writeFile(input, 'source');

  const probe = new FakeChild();
  const transcoder = new FakeChild();
  let outputPath = '';
  let notifyTranscoderStarted!: () => void;
  const transcoderStarted = new Promise<void>((resolve) => {
    notifyTranscoderStarted = resolve;
  });
  spawnMock.mockImplementation((binary: string, args: string[]) => {
    if (binary === 'probe') {
      queueMicrotask(() => {
        probe.stdout.end(
          JSON.stringify({
            streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le' }],
            format: { duration: '1.25' },
          }),
        );
        probe.stderr.end();
        probe.emit('close', 0, null);
      });
      return probe;
    }
    outputPath = args.at(-1)!;
    notifyTranscoderStarted();
    return transcoder;
  });
  vi.stubEnv('LISTENING_FFPROBE', 'probe');
  vi.stubEnv('LISTENING_FFMPEG', 'ffmpeg');

  try {
    const controller = new AbortController();
    const reason = new Error('已取消');
    const preparing = prepareImportedAudio(directory, input, controller.signal);
    let settled = false;
    void preparing.then(
      () => (settled = true),
      () => (settled = true),
    );
    await transcoderStarted;
    controller.abort(reason);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(transcoder.kill).toHaveBeenCalledWith('SIGKILL');
    expect(settled).toBe(false);

    await writeFile(outputPath, 'partial output flushed before process close');
    expect(await readFile(outputPath, 'utf8')).toContain('partial output');
    transcoder.stdout.end();
    transcoder.stderr.end();
    transcoder.emit('close', null, 'SIGKILL');

    await expect(preparing).rejects.toBe(reason);
    expect(await readdir(join(directory, 'tmp'))).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
