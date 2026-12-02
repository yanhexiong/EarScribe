import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';

it('lists only the requested material versions as narrow metadata in descending order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'revision-catalog-'));
  const built = await buildServer({ dataDir: dir, serveWeb: false });
  try {
    const make = (title: string) =>
      built.runtime.app.createMaterial({
        title,
        initialText: 'We listen.',
        initialSegments: [
          {
            text: 'We listen.',
            textStartOffset: 0,
            textEndOffset: 10,
          },
        ],
      });
    const material = make('Versioned');
    const other = make('Unrelated');
    const revision = built.runtime.app.createRevision(material.material.id, {
      correctedText: 'We learn.',
      transcriptKind: 'edited',
      segments: [
        {
          text: 'We learn.',
          textStartOffset: 0,
          textEndOffset: 9,
        },
      ],
    });
    const response = await built.server.inject({
      method: 'GET',
      url: `/api/v1/materials/${material.material.id}/revisions`,
    });
    expect(response.statusCode).toBe(200);
    const items = response.json().data;
    expect(items.map((item: { id: string }) => item.id)).toEqual([
      revision.id,
      material.revision!.id,
    ]);
    expect(items[0]).toMatchObject({ revisionNumber: 2, parentRevisionId: material.revision!.id });
    expect(response.body).not.toContain('correctedText');
    expect(response.body).not.toContain('segments');
    expect(response.body).not.toContain(other.revision!.id);
    const missing = await built.server.inject({
      method: 'GET',
      url: '/api/v1/materials/missing/revisions',
    });
    expect(missing.statusCode).toBe(404);
  } finally {
    await built.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
