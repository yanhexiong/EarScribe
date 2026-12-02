import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createRuntime,
  mediaToolsDirectory,
  mediaToolFile,
  MEDIA_TOOLS,
  resolveMediaTool,
  removeComponent,
} from '@listening/runtime';
import JSZip from 'jszip';
import { installComponent } from './component-install.js';
import type { JobContext } from './job-context.js';

vi.mock('@listening/runtime', async (original) => ({
  ...(await original<typeof import('@listening/runtime')>()),
  runTool: vi.fn(async (path: string) => basename(path).replace(/\.exe$/, '') + ' version fixture'),
}));

let dir: string;
let extensions: string;
let server: ReturnType<typeof createServer>;
let runtime: Awaited<ReturnType<typeof createRuntime>>;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  runtime?.store.close();
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function fixture(valid: boolean, stalled?: () => void) {
  dir = await mkdtemp(join(tmpdir(), 'listening-component-fixture-'));
  const actualParent = join(dir, 'component-parent');
  const configuredParent = join(dir, 'component-parent-alias');
  await mkdir(actualParent);
  await symlink(actualParent, configuredParent, 'junction');
  extensions = join(configuredParent, 'custom-extensions');
  vi.stubEnv('LISTENING_DESKTOP', '1');
  vi.stubEnv('LISTENING_EXTENSIONS_DIR', extensions);
  vi.stubEnv('LISTENING_CACHE_DIR', join(dir, 'Cache'));
  vi.stubEnv('LISTENING_FFMPEG', '');
  vi.stubEnv('LISTENING_FFPROBE', '');
  vi.stubEnv('LISTENING_FFMPEG_BIN', '');
  vi.stubEnv('LISTENING_FFPROBE_BIN', '');
  vi.stubEnv('Path', dir);
  vi.stubEnv('LOCALAPPDATA', dir);
  vi.stubEnv('USERPROFILE', dir);
  const zip = new JSZip();
  for (const tool of valid ? MEDIA_TOOLS : (['ffmpeg'] as const))
    zip.file('fixture/bin/' + mediaToolFile(tool), 'fixture');
  const contents = await zip.generateAsync({ type: 'nodebuffer' });
  server = createServer((_request, response) => {
    response.setHeader('Content-Length', contents.length);
    if (stalled) {
      response.write(contents.subarray(0, 8));
      stalled();
    } else {
      response.end(contents);
    }
  });
  do {
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    if ((server.address() as AddressInfo).port > 10080) break;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } while (true);
  vi.stubEnv(
    'LISTENING_FFMPEG_DOWNLOAD_URL',
    'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  );
  runtime = await createRuntime(dir, { desktop: true });
  const { id } = runtime.jobs.enqueue('component_install', { componentId: 'ffmpeg' });
  const job = runtime.jobs.claim()!;
  expect(job.id).toBe(id);
  return { job, runtime, progress: vi.fn() } as unknown as JobContext;
}

it('downloads within an aliased managed directory and keeps a system executable on removal', async () => {
  const context = await fixture(true);
  expect(resolveMediaTool('ffmpeg', dir)).toBeNull();
  await installComponent(context);
  expect(mediaToolsDirectory(dir)).toBe(join(extensions, 'ffmpeg'));
  expect(context.progress).toHaveBeenCalledWith(
    'component-unpack',
    expect.any(String),
    expect.any(Object),
  );
  for (const tool of MEDIA_TOOLS)
    expect(resolveMediaTool(tool, dir)).toEqual({
      path: join(mediaToolsDirectory(dir), mediaToolFile(tool)),
      source: 'managed',
    });
  runtime.jobs.update(context.job.id, { status: 'succeeded' }, context.job.runId);
  const system = join(dir, 'system', mediaToolFile('ffmpeg'));
  await mkdir(join(dir, 'system'));
  await writeFile(system, 'fixture-system');
  vi.stubEnv('LISTENING_FFMPEG_BIN', system);
  await removeComponent(runtime, 'ffmpeg', 'fixture', new AbortController().signal);
  expect(resolveMediaTool('ffmpeg', dir)).toEqual({ path: system, source: 'system' });
  expect(resolveMediaTool('ffprobe', dir)).toBeNull();
});

it('discards a partial installation when one executable is missing', async () => {
  const context = await fixture(false);
  await expect(installComponent(context)).rejects.toThrow('FFmpeg');
  expect(await readdir(extensions)).toEqual(['.downloads']);
});

it('cancels a streamed download, retains the resume area and discards the staging directory', async () => {
  let received!: () => void;
  const download = new Promise<void>((resolve) => {
    received = resolve;
  });
  const context = await fixture(true, received);
  const install = installComponent(context);
  await Promise.race([download, install]);
  runtime.jobs.stop(context.job.id);
  await expect(install).rejects.toThrow();
  expect(await readdir(extensions)).toEqual(['.downloads']);
});

it('refuses to clean a junction that redirects a component outside its managed directory', async () => {
  const context = await fixture(true);
  runtime.jobs.update(context.job.id, { status: 'failed' }, context.job.runId);
  const external = join(dir, 'unmanaged');
  await mkdir(external);
  await writeFile(join(external, 'preserve.txt'), 'fixture');
  await mkdir(extensions);
  await symlink(external, mediaToolsDirectory(dir), 'junction');
  await expect(
    removeComponent(runtime, 'ffmpeg', 'fixture', new AbortController().signal),
  ).rejects.toThrow('文件夹链接');
  expect(await readFile(join(external, 'preserve.txt'), 'utf8')).toBe('fixture');
});

it('still resolves tools already installed in the old data directory', async () => {
  await fixture(true);
  const legacy = join(dir, 'runtime-components', 'ffmpeg');
  await mkdir(legacy, { recursive: true });
  for (const tool of MEDIA_TOOLS) {
    const path = join(legacy, mediaToolFile(tool));
    await writeFile(path, 'legacy fixture');
    expect(resolveMediaTool(tool, dir)).toEqual({ path, source: 'managed' });
  }
});
