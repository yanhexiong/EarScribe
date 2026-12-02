import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';

it.each(['ass', 'ssa'])(
  'imports bilingual %s subtitle uploads through the revision boundary',
  async (extension) => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-ass-import-'));
    const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
    try {
      const material = runtime.app.createMaterial({
        title: 'Bilingual subtitles',
        durationMs: 5000,
      });
      const form = new FormData();
      form.set('expectedRevisionId', '');
      form.set(
        'document',
        new Blob([
          '[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Yeah.\\N对。',
        ]),
        `captions.${extension}`,
      );
      const encoded = new Request('http://localhost/', { method: 'POST', body: form });
      const response = await server.inject({
        method: 'POST',
        url: `/api/v1/materials/${material.material.id}/transcript`,
        headers: { 'content-type': encoded.headers.get('content-type')! },
        payload: Buffer.from(await encoded.arrayBuffer()),
      });
      expect(response.statusCode).toBe(200);
      const saved = runtime.app.getMaterialDetail(material.material.id);
      expect(saved.segments).toHaveLength(1);
      expect(saved.segments[0]).toMatchObject({
        text: 'Yeah.',
        timeStartMs: 1000,
        timeEndMs: 2000,
      });
      const translation = runtime.store.read({
        aggregate: 'revision',
        id: saved.revision!.id,
      }).translations;
      expect(translation?.[0]?.text).toBe('对。');
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
