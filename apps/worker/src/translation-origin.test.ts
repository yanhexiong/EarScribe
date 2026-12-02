import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { translateSegments } from './translate-segments.js';

it('records model provenance and manual replacement through the shared translation writer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'translation-origin-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const material = runtime.app.createMaterial({ title: 'Origin', initialText: 'Wait here.' });
    const job = runtime.jobs.enqueue('translate_segments', {});
    const claimed = runtime.jobs.claim()!;
    await translateSegments(
      runtime,
      claimed,
      material.revision!.id,
      { scope: 'missing' },
      {
        kind: 'text',
        generateStructured: async () => ({
          data: { text: '在这里等。' },
          model: 'fake-model',
          responseId: null,
          finishReason: null,
          usage: null,
        }),
      },
      () => {},
      { protocol: 'openai-chat', baseURL: 'https://fake.invalid/v1', model: 'fake-model' },
    );
    const state = runtime.store.read({ aggregate: 'revision', id: material.revision!.id });
    expect(state.translations?.[0]).toMatchObject({
      source: 'model',
      origin: { kind: 'model', model: 'fake-model' },
    });
    const read = await server.inject({
      method: 'GET',
      url: `/api/v1/revisions/${material.revision!.id}/translations`,
    });
    expect(read.json().data.items[0].origin).toEqual({ kind: 'model', model: 'fake-model' });
    const manual = await server.inject({
      method: 'PUT',
      url: `/api/v1/revisions/${material.revision!.id}/translations/${material.segments[0]!.id}`,
      payload: { expectedVersion: 1, text: '请在这里等。' },
    });
    expect(manual.statusCode).toBe(200);
    expect(manual.json().data).toMatchObject({ source: 'user', origin: { kind: 'user' } });
    expect(runtime.jobs.get(job.id)?.status).toBe('running');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
