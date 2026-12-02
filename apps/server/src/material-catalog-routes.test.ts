import Fastify from 'fastify';
import { createEmptyState, type AppState, type Material } from '@listening/contracts';
import { SqliteStore } from '@listening/storage';
import type { Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { registerMaterialCatalogRoutes } from './material-catalog-routes.js';
import { expect, it } from 'vitest';

const now = '2026-10-30T00:00:00.000Z';

function material(id: string, overrides: Partial<Material> = {}): Material {
  return {
    id,
    learnerId: 'local',
    title: 'Listening tools',
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: 'Technology',
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'unknown',
    mediaId: null,
    durationMs: null,
    currentRevisionId: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...overrides,
  };
}

it('preserves catalog search and archive filtering without reading unrelated payloads', async () => {
  const store = new SqliteStore<AppState>(':memory:', () =>
    createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
  );
  const server = Fastify({ logger: false });
  try {
    store.runFullSnapshot((state) => {
      state.materials.push(
        material('active-material'),
        material('archived-material', { archivedAt: now, series: 'Other' }),
      );
    });
    store.db
      .prepare(
        "INSERT INTO state_rows(entity,id,position,json) VALUES('blanks','poison-blank',0,'not-json')",
      )
      .run();
    store.db
      .prepare(
        "INSERT INTO state_rows(entity,id,position,json) VALUES('attempts','poison-history',0,'{}')",
      )
      .run();

    const route: RouteRegistrar = (method, path, handler) => {
      server.route({
        method,
        url: path,
        handler: async (request) => ({ data: await handler(request) }),
      });
    };
    registerMaterialCatalogRoutes(route, { store } satisfies Pick<Runtime, 'store'>);

    const all = await server.inject({ method: 'GET', url: '/materials' });
    expect(all.statusCode).toBe(200);
    expect(all.json().data.map((row: Material) => row.id)).toEqual(['active-material']);
    expect(all.json().data[0].workflow).toMatchObject({
      stage: 'transcript',
      revisionStatus: null,
      exerciseVersionCount: 0,
      hasReadyExercise: false,
      hasAudio: false,
      unalignedSegmentCount: 0,
    });

    const searched = await server.inject({ method: 'GET', url: '/materials?q=TECHNOLOGY' });
    expect(searched.statusCode).toBe(200);
    expect(searched.json().data.map((row: Material) => row.id)).toEqual(['active-material']);
    const empty = await server.inject({ method: 'GET', url: '/materials?q=missing' });
    expect(empty.json().data).toEqual([]);
  } finally {
    await server.close();
    store.close();
  }
});
