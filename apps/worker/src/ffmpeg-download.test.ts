import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadFfmpegAsset, ffmpegMirrorAssets } from './ffmpeg-download.js';

const bytes = Buffer.from('abcdefghij');
const sha256 = createHash('sha256').update(bytes).digest('hex');
let folder: string;
let part: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'listening-ffmpeg-resume-'));
  part = join(folder, 'archive.part');
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

function transfer(request: typeof fetch, progress = vi.fn()) {
  return downloadFfmpegAsset({
    url: new URL('https://registry.npmmirror.com/test.gz'),
    part,
    maxBytes: bytes.length,
    bytes: bytes.length,
    sha256,
    source: 'npmmirror',
    request,
    signal: new AbortController().signal,
    progress,
  });
}

it('resumes a staged prefix and verifies the whole asset and source readout', async () => {
  await writeFile(part, bytes.subarray(0, 4));
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    expect(new Headers(init?.headers).get('range')).toBe('bytes=4-');
    return new Response(bytes.subarray(4), {
      status: 206,
      headers: { 'Content-Range': 'bytes 4-9/10', 'Content-Length': '6' },
    });
  });
  const progress = vi.fn();
  await transfer(request, progress);
  expect(await readFile(part)).toEqual(bytes);
  expect(progress).toHaveBeenCalledWith(
    'component-download',
    '下载组件',
    expect.objectContaining({
      detail: expect.stringMatching(/npmmirror · .* (?:MB|KB)\/s/u),
      completedUnits: 10,
    }),
  );
});

it('restarts from zero when the mirror ignores Range', async () => {
  await writeFile(part, 'wrong');
  await transfer(async () => new Response(bytes, { headers: { 'Content-Length': '10' } }));
  expect(await readFile(part)).toEqual(bytes);
});

it('discards an inconsistent ranged response or checksum', async () => {
  await writeFile(part, bytes.subarray(0, 4));
  await expect(
    transfer(
      async () =>
        new Response(bytes.subarray(4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 3-8/10' },
        }),
    ),
  ).rejects.toThrow('Content-Range');
  await expect(readFile(part)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(transfer(async () => new Response('0123456789'))).rejects.toThrow('SHA-256');
  await expect(readFile(part)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(ffmpegMirrorAssets.reduce((total, file) => total + file.bytes, 0)).toBe(59115099);
});
