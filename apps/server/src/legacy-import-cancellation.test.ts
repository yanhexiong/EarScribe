import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
const parserState = vi.hoisted(() => ({ parse: vi.fn() }));
vi.mock('../../../packages/runtime/src/configured-text-parser.js', async (original) => ({
  ...(await original<object>()),
  configuredTextParser: () => ({ parse: parserState.parse }),
}));
let built: Awaited<ReturnType<typeof buildServer>> | undefined;
let dir: string;
afterEach(async () => {
  await built?.server.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
it('stages audio until document parsing succeeds and removes it when the client cancels parsing', async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-import-cancel-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
  let parsing!: () => void;
  const entered = new Promise<void>((resolve) => {
    parsing = resolve;
  });
  let finish!: (value: unknown) => void;
  parserState.parse.mockImplementation(() => {
    parsing();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const form = new FormData();
  form.append('audio', new Blob([Buffer.from('audio is staged before validation')]), 'fixture.wav');
  form.append('text', 'A short transcript.');
  const encoded = new Request('http://localhost', { method: 'POST', body: form });
  const base = await built.server.listen({ host: '127.0.0.1', port: 0 });
  const client = request(base + '/api/v1/materials/import', {
    method: 'POST',
    headers: { 'content-type': encoded.headers.get('content-type')! },
  });
  client.on('error', () => undefined);
  client.end(Buffer.from(await encoded.arrayBuffer()));
  await entered;
  expect(built.runtime.store.list('media')).toEqual([]);
  client.destroy();
  await new Promise((resolve) => setTimeout(resolve, 20));
  finish({ text: 'A short transcript.', segments: [], warnings: [] });
  await vi.waitFor(async () => expect(await readdir(join(dir, 'tmp'))).toEqual([]));
  expect(built.runtime.store.list('media')).toEqual([]);
  expect(built.runtime.store.readFullSnapshot().materials).toEqual([]);
});
