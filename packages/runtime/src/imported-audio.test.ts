import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareImportedAudio } from './imported-audio.js';

afterEach(() => vi.unstubAllEnvs());
// The fake ffmpeg/ffprobe binaries use POSIX shebangs; keep product tests active on POSIX CI.
const itPosixFixture = it.skipIf(process.platform === 'win32');

async function fixture(dir: string, codec: string) {
  await mkdir(join(dir, 'tmp'), { recursive: true });
  const input = join(dir, 'source.media');
  await writeFile(input, 'source');
  const ffprobe = join(dir, 'ffprobe.cjs');
  const ffmpeg = join(dir, 'ffmpeg.cjs');
  await writeFile(
    ffprobe,
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({streams:[{codec_type:'audio',codec_name:${JSON.stringify(codec)}}],format:{duration:'12.5'}}));
`,
  );
  await writeFile(
    ffmpeg,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.AUDIO_ARGS, JSON.stringify(args));
fs.writeFileSync(args[args.length - 1], 'prepared-audio');
`,
  );
  await Promise.all([chmod(ffprobe, 0o700), chmod(ffmpeg, 0o700)]);
  vi.stubEnv('LISTENING_FFPROBE', ffprobe);
  vi.stubEnv('LISTENING_FFMPEG', ffmpeg);
  vi.stubEnv('AUDIO_ARGS', join(dir, 'args.json'));
  return { input, argsPath: join(dir, 'args.json') };
}

describe('local import audio preparation', () => {
  itPosixFixture.each([
    ['mp3', '.mp3', undefined],
    ['aac', '.m4a', '+faststart'],
    ['opus', '.ogg', 'ogg'],
  ])('copies compatible %s audio without re-encoding', async (codec, extension, muxer) => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-import-audio-'));
    try {
      const source = await fixture(dir, codec);
      const prepared = await prepareImportedAudio(dir, source.input);
      const args = JSON.parse(await readFile(source.argsPath, 'utf8')) as string[];
      expect(prepared).toMatchObject({
        extension,
        durationMs: 12500,
        sourceCodec: codec,
        mode: 'copy',
      });
      expect(prepared.path.endsWith(extension)).toBe(true);
      expect(args).toContain('copy');
      expect(args).not.toContain('libmp3lame');
      if (muxer === '+faststart') expect(args).toContain('+faststart');
      if (muxer === 'ogg')
        expect(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2)).toEqual(['-f', 'ogg']);
      await rm(prepared.path, { force: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  itPosixFixture('converts other audio codecs to MP3', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-import-audio-'));
    try {
      const source = await fixture(dir, 'pcm_s16le');
      const prepared = await prepareImportedAudio(dir, source.input);
      const args = JSON.parse(await readFile(source.argsPath, 'utf8')) as string[];
      expect(prepared).toMatchObject({
        extension: '.mp3',
        sourceCodec: 'pcm_s16le',
        mode: 'transcode',
      });
      expect(args.slice(args.indexOf('-c:a'), args.indexOf('-c:a') + 2)).toEqual([
        '-c:a',
        'libmp3lame',
      ]);
      expect(args.slice(args.indexOf('-b:a'), args.indexOf('-b:a') + 2)).toEqual(['-b:a', '128k']);
      await rm(prepared.path, { force: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  itPosixFixture('stops audio preparation and removes partial output when cancelled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-import-audio-cancel-'));
    try {
      const source = await fixture(dir, 'pcm_s16le');
      const marker = join(dir, 'started');
      const ffmpeg = join(dir, 'slow-ffmpeg.cjs');
      await writeFile(
        ffmpeg,
        `#!/usr/bin/env node
const fs = require('node:fs');
const output = process.argv.at(-1);
fs.writeFileSync(output, 'partial');
fs.writeFileSync(process.env.AUDIO_STARTED, JSON.stringify({ pid: process.pid, output }));
setInterval(() => {}, 1000);
`,
      );
      await chmod(ffmpeg, 0o700);
      vi.stubEnv('LISTENING_FFMPEG', ffmpeg);
      vi.stubEnv('AUDIO_STARTED', marker);
      const controller = new AbortController();
      const preparing = prepareImportedAudio(dir, source.input, controller.signal);
      for (let attempt = 0; attempt < 200 && !(await fileExists(marker)); attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 10));
      const { output } = JSON.parse(await readFile(marker, 'utf8')) as { output: string };
      expect(await fileExists(output)).toBe(true);
      controller.abort(new Error('已取消'));
      await expect(preparing).rejects.toThrow('已取消');
      expect(await readdir(join(dir, 'tmp'))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}
