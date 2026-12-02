import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadLocalSpeechModel } from './local-model-download.js';
import {
  localSpeechModelPath,
  localSpeechModelReady,
  localSpeechModelViews,
  readLocalPythonIndex,
  saveLocalPythonIndex,
  saveLocalModelSource,
} from './local-speech-models.js';
import type { LocalSpeechModelSpec } from './local-speech-catalog.js';

const content = Buffer.from('fixture-model-bytes-for-resumable-download');
const spec: LocalSpeechModelSpec = {
  id: 'small.en',
  repository: 'fixture/model',
  revision: 'pinned-revision',
  baselineRtf: 0.19,
  files: [
    {
      name: 'model.bin',
      size: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    },
  ],
};
let dir: string;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'model-download-'));
  vi.stubEnv('LISTENING_EXTENSIONS_DIR', join(dir, 'extensions'));
  return new AbortController();
}
function response(bytes = content, offset = 0) {
  return new Response(bytes, {
    status: offset ? 206 : 200,
    headers: offset
      ? { 'content-range': `bytes ${offset}-${content.length - 1}/${content.length}` }
      : {},
  });
}

it('starts with no downloaded models and only downloads on explicit request, verifies SHA256 and publishes atomically', async () => {
  const controller = await setup();
  expect((await localSpeechModelViews(dir)).every((model) => model.state === 'missing')).toBe(true);
  const fetcher = vi.fn<typeof fetch>(async () => response());
  const progress: number[] = [];
  await downloadLocalSpeechModel(dir, spec.id, {
    spec,
    signal: controller.signal,
    fetch: fetcher,
    onProgress: (value) => progress.push(value.completedBytes),
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]![0])).toContain(
    '/fixture/model/resolve/pinned-revision/model.bin',
  );
  expect(await readFile(join(localSpeechModelPath(dir, spec.id), 'model.bin'))).toEqual(content);
  expect(await localSpeechModelReady(dir, spec)).toBe(true);
  expect(progress.at(-1)).toBe(content.length);
  if (process.platform !== 'win32')
    expect((await stat(join(localSpeechModelPath(dir, spec.id), 'model.bin'))).mode & 0o777).toBe(
      0o600,
    );
  await downloadLocalSpeechModel(dir, spec.id, { spec, signal: controller.signal, fetch: fetcher });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('retains a cancelled partial file, resumes with Range and verifies the complete bytes', async () => {
  const controller = await setup();
  const fetcher = vi.fn<typeof fetch>(async () => response(content.subarray(0, 12)));
  await expect(
    downloadLocalSpeechModel(dir, spec.id, {
      spec,
      signal: controller.signal,
      fetch: fetcher,
      onProgress: (value) => {
        if (value.phase === 'download') controller.abort(new Error('fixture cancel'));
      },
    }),
  ).rejects.toThrow('fixture cancel');
  const file = join(localSpeechModelPath(dir, spec.id), 'model.bin');
  expect(await readFile(file + '.part')).toEqual(content.subarray(0, 12));
  expect(await localSpeechModelReady(dir, spec)).toBe(false);
  const resume = vi.fn<typeof fetch>(async (_url, options) => {
    expect(new Headers(options?.headers).get('range')).toBe('bytes=12-');
    return response(content.subarray(12), 12);
  });
  await downloadLocalSpeechModel(dir, spec.id, {
    spec,
    signal: new AbortController().signal,
    fetch: resume,
  });
  expect(await readFile(file)).toEqual(content);
  expect(await localSpeechModelReady(dir, spec)).toBe(true);
});

it('restarts safely when a source ignores Range rather than appending a complete file', async () => {
  const controller = await setup();
  await expect(
    downloadLocalSpeechModel(dir, spec.id, {
      spec,
      signal: controller.signal,
      fetch: async () => response(content.subarray(0, 8)),
    }),
  ).rejects.toThrow('提前中断');
  await downloadLocalSpeechModel(dir, spec.id, {
    spec,
    signal: controller.signal,
    fetch: async () => response(),
  });
  expect(await localSpeechModelReady(dir, spec)).toBe(true);
});

it('rejects corrupt bytes, discards the damaged partial and offers a Chinese recovery action', async () => {
  const controller = await setup();
  await expect(
    downloadLocalSpeechModel(dir, spec.id, {
      spec,
      signal: controller.signal,
      fetch: async () => response(Buffer.alloc(content.length, 9)),
    }),
  ).rejects.toThrow('SHA256 校验失败');
  expect(await localSpeechModelReady(dir, spec)).toBe(false);
  await expect(
    stat(join(localSpeechModelPath(dir, spec.id), 'model.bin.part')),
  ).rejects.toMatchObject({ code: 'ENOENT' });
});

it('reports offline and unavailable downloads in Chinese, and a changed model loses readiness', async () => {
  const controller = await setup();
  await expect(
    downloadLocalSpeechModel(dir, spec.id, {
      spec,
      signal: controller.signal,
      fetch: async () => {
        throw new TypeError('offline');
      },
    }),
  ).rejects.toThrow('检查网络或更换下载源');
  await expect(
    downloadLocalSpeechModel(dir, spec.id, {
      spec,
      signal: controller.signal,
      fetch: async () => new Response(null, { status: 503 }),
    }),
  ).rejects.toThrow('HTTP 503');
  await downloadLocalSpeechModel(dir, spec.id, {
    spec,
    signal: controller.signal,
    fetch: async () => response(),
  });
  await writeFile(join(localSpeechModelPath(dir, spec.id), 'model.bin'), 'tampered');
  expect(await localSpeechModelReady(dir, spec)).toBe(false);
  await expect(saveLocalModelSource(dir, 'http://mirror.invalid')).rejects.toThrow('HTTPS');
  await saveLocalModelSource(dir, 'https://hf-mirror.com/');
});

it('defaults the Python package index to PyPI and persists an HTTP or HTTPS override', async () => {
  await setup();
  expect(await readLocalPythonIndex(dir)).toBeNull();
  await saveLocalModelSource(dir, 'https://hf-mirror.com/');
  await saveLocalPythonIndex(dir, 'http://mirror.invalid/pypi');
  expect(await readLocalPythonIndex(dir)).toBe('http://mirror.invalid/pypi');
  await expect(saveLocalPythonIndex(dir, 'file:///tmp/packages')).rejects.toThrow('HTTP 或 HTTPS');
  await expect(saveLocalPythonIndex(dir, 'https://user:password@mirror.invalid')).rejects.toThrow(
    '账号信息',
  );
  await saveLocalPythonIndex(dir, null);
  expect(await readLocalPythonIndex(dir)).toBeNull();
});
