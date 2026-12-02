import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareVideo,
  videoDirectory,
  videoFrame,
  videoFrameBatch,
  type StoredVideo,
} from './video-picture.js';
import type { Runtime } from './runtime.js';

afterEach(() => vi.unstubAllEnvs());
// These fake ffmpeg/ffprobe files are executable POSIX shebang shims. Their production behavior
// remains covered by the Linux suite; the Windows job runs the portable runtime/path tests.
const itPosixFixture = it.skipIf(process.platform === 'win32');

async function waitFor(path: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function waitForCount(path: string, count: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(path) && (await readFile(path, 'utf8')).length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${count} entries in ${path}`);
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function makeFrameFfmpeg(dir: string) {
  const executable = join(dir, 'fake-ffmpeg.cjs');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require('node:fs');
const index = fs.existsSync(process.env.FAKE_FRAME_STARTS) ? fs.readFileSync(process.env.FAKE_FRAME_STARTS, 'utf8').length : 0;
fs.appendFileSync(process.env.FAKE_FRAME_STARTS, 'x');
fs.writeFileSync(process.argv[process.argv.length - 1], Buffer.from('frame-bytes'));
setTimeout(() => {
  fs.writeFileSync(process.env.FAKE_FRAME_FINISHED + '.' + (index + 1), 'finished');
  process.exit(0);
}, 350);
`,
  );
  await chmod(executable, 0o700);
  return executable;
}

async function videoPreparationFixture(
  dir: string,
  codec: string,
  pixelFormat: string,
  formatName: string,
) {
  await mkdir(join(dir, 'tmp'), { recursive: true });
  const input = join(dir, 'source.mp4');
  await writeFile(input, 'video-input');
  const ffprobe = join(dir, 'fake-ffprobe.cjs');
  const ffmpeg = join(dir, 'fake-ffmpeg.cjs');
  await writeFile(
    ffprobe,
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({streams:[{codec_type:'video',codec_name:${JSON.stringify(codec)},pix_fmt:${JSON.stringify(pixelFormat)},duration:'2.5',width:1280,height:720,avg_frame_rate:'30/1'}],format:{format_name:${JSON.stringify(formatName)},duration:'2.5'}}));
`,
  );
  await writeFile(
    ffmpeg,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_VIDEO_ARGS, JSON.stringify(args));
fs.writeFileSync(args[args.length - 1], 'prepared');
process.stdout.write('out_time_ms=1250000\\nprogress=continue\\nout_time_ms=2500000\\nprogress=end\\n');
`,
  );
  await Promise.all([chmod(ffprobe, 0o700), chmod(ffmpeg, 0o700)]);
  return { input, ffprobe, ffmpeg };
}

async function fixtureRuntime(dir: string, id: string, durationMs = 5000) {
  await mkdir(join(dir, 'tmp'), { recursive: true });
  const directory = videoDirectory({ dir } as Runtime, id);
  await mkdir(directory, { recursive: true });
  const video: StoredVideo = {
    materialId: id,
    filename: 'source.mp4',
    width: 320,
    height: 240,
    durationMs,
    sourceUrl: null,
  };
  await writeFile(join(directory, video.filename), 'fixture');
  const runtime = {
    dir,
    app: { getMaterialDetail: () => ({ material: { durationMs, sourceUrl: null } }) },
    store: {
      get: (collection: string) => (collection === 'videoSources' ? video : undefined),
    },
    jobs: { list: () => [] },
  } as unknown as Runtime;
  return { runtime, directory };
}

itPosixFixture('extracts 32 cropped subtitle frames in one FFmpeg call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-frame-batch-'));
  try {
    const executable = join(dir, 'batch-ffmpeg.cjs');
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const outputs = args.filter((arg) => arg.endsWith('.jpg'));
outputs.forEach((output, index) => fs.writeFileSync(output, String(index)));
fs.writeFileSync(process.env.FAKE_BATCH_ARGS, JSON.stringify(args));
`,
    );
    await chmod(executable, 0o700);
    const argsFile = join(dir, 'args.json');
    vi.stubEnv('LISTENING_FFMPEG', executable);
    vi.stubEnv('FAKE_BATCH_ARGS', argsFile);
    const { runtime } = await fixtureRuntime(dir, 'frame-batch-32');
    const frames = await videoFrameBatch(
      runtime,
      'frame-batch-32',
      Array.from({ length: 32 }, (_, index) => index * 125),
      320,
      { left: 0, right: 1, top: 0.72, bottom: 1 },
      undefined,
      1,
    );
    const args = JSON.parse(await readFile(argsFile, 'utf8')) as string[];
    const filters = args[args.indexOf('-filter_complex') + 1]!;
    expect(frames.map((frame) => frame.toString())).toEqual(
      Array.from({ length: 32 }, (_, index) => String(index)),
    );
    expect(filters).toContain('split=32');
    expect(filters.indexOf('crop=')).toBeLessThan(filters.indexOf('scale='));
    expect(args[args.indexOf('-threads') + 1]).toBe('1');
    await expect(
      videoFrameBatch(
        runtime,
        'frame-batch-32',
        Array.from({ length: 33 }, (_, index) => index * 100),
        320,
        { left: 0, right: 1, top: 0.72, bottom: 1 },
      ),
    ).rejects.toThrow('取帧时间超出视频范围或批量上限');
    await expect(
      videoFrameBatch(
        runtime,
        'frame-batch-32',
        [0],
        320,
        { left: 0, right: 1, top: 0.72, bottom: 1 },
        undefined,
        3,
      ),
    ).rejects.toThrow('取帧时间超出视频范围或批量上限');
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('video picture cancellation', () => {
  itPosixFixture('keeps a shared frame extraction alive when one consumer cancels', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-frame-cancel-'));
    try {
      const starts = join(dir, 'starts');
      const finished = join(dir, 'finished');
      const executable = await makeFrameFfmpeg(dir);
      vi.stubEnv('LISTENING_FFMPEG', executable);
      vi.stubEnv('FAKE_FRAME_STARTS', starts);
      vi.stubEnv('FAKE_FRAME_FINISHED', finished);
      const { runtime } = await fixtureRuntime(dir, 'frame-share');
      const firstController = new AbortController();
      const secondController = new AbortController();
      const first = videoFrame(
        runtime,
        'frame-share',
        1000,
        320,
        undefined,
        firstController.signal,
      );
      const second = videoFrame(
        runtime,
        'frame-share',
        1000,
        320,
        undefined,
        secondController.signal,
      );
      const firstRejected = expect(first).rejects.toThrow('first consumer left');
      await waitFor(starts);
      await delay(30);
      firstController.abort(new Error('first consumer left'));
      await firstRejected;
      await expect(second).resolves.toEqual(Buffer.from('frame-bytes'));
      expect(await readFile(finished + '.1', 'utf8')).toBe('finished');
      expect(await readdir(join(dir, 'media', 'video-cache'))).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  itPosixFixture(
    'releases cancelled shared extraction and allows a fresh frame request',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'listening-frame-cancel-'));
      try {
        const starts = join(dir, 'starts');
        const finished = join(dir, 'finished');
        const executable = await makeFrameFfmpeg(dir);
        vi.stubEnv('LISTENING_FFMPEG', executable);
        vi.stubEnv('FAKE_FRAME_STARTS', starts);
        vi.stubEnv('FAKE_FRAME_FINISHED', finished);
        const { runtime, directory } = await fixtureRuntime(dir, 'frame-stop');
        const firstController = new AbortController();
        const secondController = new AbortController();
        const first = videoFrame(
          runtime,
          'frame-stop',
          1000,
          320,
          undefined,
          firstController.signal,
        );
        const second = videoFrame(
          runtime,
          'frame-stop',
          1000,
          320,
          undefined,
          secondController.signal,
        );
        const rejected = Promise.all([
          expect(first).rejects.toThrow('first consumer left'),
          expect(second).rejects.toThrow('second consumer left'),
        ]);
        await waitFor(starts);
        await delay(30);
        firstController.abort(new Error('first consumer left'));
        secondController.abort(new Error('second consumer left'));
        await rejected;
        expect(await readdir(directory)).toEqual(['source.mp4']);
        const fresh = videoFrame(runtime, 'frame-stop', 1000, 320);
        await waitForCount(starts, 2);
        await expect(fresh).resolves.toEqual(Buffer.from('frame-bytes'));
        expect(existsSync(finished + '.1')).toBe(false);
        expect(await readFile(finished + '.2', 'utf8')).toBe('finished');
        const files = await readdir(directory);
        expect(files).toHaveLength(2);
        expect(files.some((name) => name.endsWith('.jpg'))).toBe(true);
        expect(files.some((name) => name.endsWith('.cache.tmp'))).toBe(false);
        expect(readFileSync(starts, 'utf8')).toBe('xx');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  itPosixFixture('removes a partial prepared video when transcoding fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-video-prepare-'));
    try {
      const tmp = join(dir, 'tmp');
      await mkdir(tmp);
      const input = join(dir, 'input.mp4');
      await writeFile(input, 'video-input');
      const ffprobe = join(dir, 'fake-ffprobe.cjs');
      const ffmpeg = join(dir, 'fake-ffmpeg.cjs');
      await writeFile(
        ffprobe,
        `#!/usr/bin/env node
process.stdout.write(JSON.stringify({streams:[{codec_type:'video',duration:'2.5',width:640,height:480,avg_frame_rate:'30/1'}],format:{duration:'2.5'}}));
`,
      );
      await writeFile(
        ffmpeg,
        `#!/usr/bin/env node
require('node:fs').writeFileSync(process.argv[process.argv.length - 1], 'partial');
process.exit(2);
`,
      );
      await Promise.all([chmod(ffprobe, 0o700), chmod(ffmpeg, 0o700)]);
      vi.stubEnv('LISTENING_FFPROBE', ffprobe);
      vi.stubEnv('LISTENING_FFMPEG', ffmpeg);
      await expect(prepareVideo({ dir } as Runtime, input, 2500, null)).rejects.toThrow(
        '音频处理失败',
      );
      expect(await readdir(tmp)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('prepared video formats', () => {
  itPosixFixture.each([
    ['h264', 'yuv420p', 'mov,mp4,m4a,3gp,3g2,mj2', '.mp4', 'mp4', 'remux'],
    ['vp9', 'yuv420p', 'matroska,webm', '.webm', 'webm', 'remux'],
    ['av1', 'yuv420p10le', 'matroska,webm', '.webm', 'webm', 'remux'],
    ['hevc', 'yuv420p', 'matroska,webm', '.mp4', 'libx264', 'transcode'],
  ])(
    'uses %s/%s as browser-compatible %s output via %s',
    async (codec, pixelFormat, formatName, extension, expectedCodec, expectedMode) => {
      const dir = await mkdtemp(join(tmpdir(), 'listening-video-format-'));
      try {
        const fixture = await videoPreparationFixture(dir, codec, pixelFormat, formatName);
        const argsFile = join(dir, 'args.json');
        vi.stubEnv('LISTENING_FFPROBE', fixture.ffprobe);
        vi.stubEnv('LISTENING_FFMPEG', fixture.ffmpeg);
        vi.stubEnv('FAKE_VIDEO_ARGS', argsFile);
        const progress: Array<{ mode: string; completedMs: number; totalMs: number }> = [];
        const prepared = await prepareVideo(
          { dir } as Runtime,
          fixture.input,
          2500,
          null,
          undefined,
          (update) => progress.push(update),
        );
        const args = JSON.parse(await readFile(argsFile, 'utf8')) as string[];
        expect(prepared.filename.endsWith(extension)).toBe(true);
        expect(args).toContain(expectedCodec === 'libx264' ? 'libx264' : 'copy');
        expect(args).toContain('-progress');
        expect(progress.at(-1)).toEqual({ mode: expectedMode, completedMs: 2500, totalMs: 2500 });
        if (expectedMode === 'remux') {
          expect(args).not.toContain('libx264');
          expect(args).not.toContain('-vf');
          expect(prepared.width).toBe(1280);
        } else {
          expect(args).toContain('-vf');
          expect(prepared.width).toBe(1280);
        }
        await rm(prepared.path, { force: true });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  itPosixFixture(
    'stops an incompatible transcode and removes partial output on cancellation',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'listening-video-cancel-'));
      try {
        const fixture = await videoPreparationFixture(dir, 'hevc', 'yuv420p', 'matroska,webm');
        const marker = join(dir, 'started');
        const ffmpeg = join(dir, 'slow-ffmpeg.cjs');
        await writeFile(
          ffmpeg,
          `#!/usr/bin/env node
const fs = require('node:fs');
const output = process.argv.at(-1);
fs.writeFileSync(process.env.FAKE_VIDEO_STARTED, 'yes');
fs.writeFileSync(output, 'partial');
setInterval(() => {}, 1000);
`,
        );
        await chmod(ffmpeg, 0o700);
        vi.stubEnv('LISTENING_FFPROBE', fixture.ffprobe);
        vi.stubEnv('LISTENING_FFMPEG', ffmpeg);
        vi.stubEnv('FAKE_VIDEO_STARTED', marker);
        const controller = new AbortController();
        const preparation = prepareVideo(
          { dir } as Runtime,
          fixture.input,
          2500,
          null,
          controller.signal,
        );
        await waitFor(marker);
        controller.abort(new Error('已取消'));
        await expect(preparation).rejects.toThrow('已取消');
        expect(await readdir(join(dir, 'tmp'))).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
