import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, expect, it } from 'vitest';
import { createRuntime, type Runtime } from './runtime.js';

const fixtureUrl = new URL(
  '../../../tests/fixtures/round20-legacy-backup-v1.json',
  import.meta.url,
);
let runtime: Runtime | undefined;
let dir: string | undefined;

afterEach(async () => {
  runtime?.store.close();
  runtime = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

it('restores a legacy v1 backup into the normalized schema and retains translations after reopen', async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-legacy-backup-'));
  runtime = await createRuntime(dir);
  runtime.app.createMaterial({ title: 'Replaced state' });
  const pending = runtime.jobs.enqueue('subtitle_ocr', { materialId: 'temporary' });
  runtime.jobs.checkpoint(pending.id, 'ocr-frames-large', { frames: ['old checkpoint'] });
  runtime.store.db
    .prepare(
      'INSERT INTO target_evidence(blank_id,analyzer_version,signature,evidence_json) VALUES(?,?,?,?)',
    )
    .run('obsolete-derived-row', 'stale-version', 'stale-signature', '{}');

  const legacy = JSON.parse(await readFile(fixtureUrl, 'utf8')) as {
    snapshot: {
      schemaVersion: 1;
      state: { materials: Array<{ id: string }>; translations: Array<unknown> };
      records: Array<{ collection: string; id: string; json: string }>;
    };
  };
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(legacy));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });

  const restore = await runtime.backups.validate(bytes);
  expect(restore.materialCount).toBe(1);
  await runtime.backups.apply(restore.id);

  runtime.store.close();
  runtime = await createRuntime(dir);

  const state = runtime.store.readFullSnapshot();
  expect(state.materials.map((material) => material.id)).toEqual(
    legacy.snapshot.state.materials.map((material) => material.id),
  );
  expect(state.translations).toEqual(legacy.snapshot.state.translations);
  expect(runtime.store.exportData()).toEqual(legacy.snapshot);
  expect(runtime.store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 6 });
  expect(
    runtime.derivedRegistry.status(runtime.store.db).map(({ name, state }) => ({ name, state })),
  ).toEqual([
    { name: 'target_evidence', state: 'stale' },
    { name: 'history', state: 'stale' },
    { name: 'statistics', state: 'stale' },
  ]);
  expect(
    runtime.store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='application_state'")
      .get(),
  ).toBeUndefined();
  expect(runtime.jobs.list().map(({ type }) => type)).toEqual(['derived_rebuild']);
});
