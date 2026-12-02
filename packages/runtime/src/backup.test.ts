import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import { createRuntime, type Runtime } from './runtime.js';
import {
  readMaterialProcessingOptions,
  saveMaterialProcessingOptions,
} from './material-processing-options.js';
import { readParserRules, saveParserRule, setParserRuleEnabled } from './parser-rules.js';
let runtime: Runtime;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-restore-'));
  runtime = await createRuntime(dir);
  runtime.app.createMaterial({ title: 'Before backup' });
  await writeFile(join(dir, 'documents', 'original.txt'), 'Fixture');
  runtime.store.put('originalDocuments', 'document-one', { filename: 'original.txt' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  runtime.store.close();
  await rm(dir, { recursive: true, force: true });
});
async function archive() {
  const record = await runtime.backups.create();
  return readFile(join(dir, 'backups', record.filename));
}
it('restores custom parser rules and their enabled state without including provider secrets', async () => {
  saveParserRule(dir, {
    id: 'personal-article',
    name: 'My articles',
    description: '',
    version: 1,
    hosts: ['example.com'],
    contentSelector: 'article',
    excludeSelectors: ['nav'],
  });
  setParserRuleEnabled(dir, 'personal-article', false);
  await writeFile(
    join(dir, 'secrets.json'),
    JSON.stringify({ ocr: { apiKey: 'private-test-token' } }),
  );
  const pending = runtime.jobs.enqueue('ocr_import', { uploadFile: 'ocr-fixture.pdf' });
  runtime.jobs.update(pending.id, {
    checkpoints: {
      ocrTaskRef: {
        mode: 'upload',
        batchId: 'batch',
        uploadUrl: 'https://upload.example.com?secret=signed-test-token',
      },
    },
  });
  const bytes = await archive();
  const zip = await JSZip.loadAsync(bytes);
  expect(await zip.file('manifest.json')!.async('string')).not.toContain('private-test-token');
  expect(await zip.file('manifest.json')!.async('string')).not.toContain('signed-test-token');
  expect(runtime.jobs.get(pending.id)?.checkpoints.ocrTaskRef).toHaveProperty('uploadUrl');
  const validated = await runtime.backups.validate(bytes);
  const current = readParserRules(dir).find((info) => info.rule.id === 'personal-article')!;
  saveParserRule(dir, { ...current.rule, contentSelector: 'main' }, current.rule.version);
  setParserRuleEnabled(dir, 'personal-article', true);
  await runtime.backups.apply(validated.id);
  expect(readParserRules(dir).find((info) => info.rule.id === 'personal-article')).toMatchObject({
    enabled: false,
    rule: { version: 1, contentSelector: 'article' },
  });
  expect(await readFile(join(dir, 'secrets.json'), 'utf8')).toContain('private-test-token');
});
it('rejects an incomplete original-document manifest before offering restore', async () => {
  const zip = await JSZip.loadAsync(await archive());
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  manifest.assets = [];
  zip.file('manifest.json', JSON.stringify(manifest));
  zip.remove('documents/original.txt');
  await expect(
    runtime.backups.validate(await zip.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toThrow('原始文档清单不完整');
  expect(runtime.store.list('restores')).toHaveLength(0);
});
it('backs up and restores per-revision processing options with revision reference validation', async () => {
  const material = runtime.app.createMaterial({
    title: 'Configured transcript',
    initialText: 'One line.',
  });
  const options = {
    splitOnCommas: false,
    maxSentenceWords: 11,
    audio: {
      enabled: true,
      minSilenceMs: 5000,
      noiseDb: -45,
      paddingMs: 250,
      defaultAction: 'keep' as const,
    },
  };
  saveMaterialProcessingOptions(runtime, material.revision!.id, options);
  const bytes = await archive();
  const zip = await JSZip.loadAsync(bytes);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as {
    snapshot: { records: Array<{ collection: string; id: string; json: string }> };
  };
  expect(manifest.snapshot.records).toContainEqual({
    collection: 'materialProcessingOptions',
    id: material.revision!.id,
    json: JSON.stringify(options),
  });

  saveMaterialProcessingOptions(runtime, material.revision!.id, {
    ...options,
    maxSentenceWords: 18,
  });
  const validated = await runtime.backups.validate(bytes);
  await runtime.backups.apply(validated.id);
  expect(readMaterialProcessingOptions(runtime, material.revision!.id)).toEqual(options);

  const invalidZip = await JSZip.loadAsync(bytes);
  const invalidManifest = JSON.parse(await invalidZip.file('manifest.json')!.async('string'));
  const row = invalidManifest.snapshot.records.find(
    (record: { collection: string }) => record.collection === 'materialProcessingOptions',
  );
  row.id = 'missing-revision';
  invalidZip.file('manifest.json', JSON.stringify(invalidManifest));
  await expect(
    runtime.backups.validate(await invalidZip.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toThrow('没有对应文本版本');
});
it('rolls back the state swap when preserving the pre-restore backup fails', async () => {
  const validated = await runtime.backups.validate(await archive());
  runtime.app.createMaterial({ title: 'Keep after failed restore' });
  const original = runtime.store.put.bind(runtime.store);
  let calls = 0;
  vi.spyOn(runtime.store, 'put').mockImplementation((collection, id, value) => {
    if (collection === 'backups' && ++calls === 2) throw new Error('fixture disk failure');
    return original(collection, id, value);
  });
  await expect(runtime.backups.apply(validated.id)).rejects.toThrow('fixture disk failure');
  expect(runtime.store.readFullSnapshot().materials).toHaveLength(2);
  expect(runtime.store.get('maintenance', 'active')).toBeUndefined();
  expect(await readFile(join(dir, 'documents', 'original.txt'), 'utf8')).toBe('Fixture');
  expect(
    (await readdir(join(dir, 'documents'))).some((name) => name.startsWith(validated.id)),
  ).toBe(false);
});

it('cancels restore apply after output writing starts and preserves state and files', async () => {
  await writeFile(join(dir, 'documents', 'large.bin'), Buffer.alloc(32 * 1024 * 1024, 0x61));
  runtime.store.put('originalDocuments', 'large-document', { filename: 'large.bin' });
  const validated = await runtime.backups.validate(await archive());
  runtime.app.createMaterial({ title: 'Keep after cancelled restore' });
  const stateBefore = JSON.stringify(runtime.store.readFullSnapshot());
  const documentsBefore = (await readdir(join(dir, 'documents'))).sort();
  const mediaBefore = (await readdir(join(dir, 'media'))).sort();
  const controller = new AbortController();
  let sawRestoreFile = false;
  let watching = true;
  const watcher = (async () => {
    while (watching && !controller.signal.aborted) {
      const files = await readdir(join(dir, 'documents'));
      if (files.some((name) => name.startsWith(validated.id + '-'))) {
        sawRestoreFile = true;
        controller.abort();
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 2));
    }
  })();

  try {
    await expect(
      runtime.backups.apply(validated.id, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    watching = false;
    if (!controller.signal.aborted) controller.abort();
    await watcher;
  }

  expect(sawRestoreFile).toBe(true);
  expect(JSON.stringify(runtime.store.readFullSnapshot())).toBe(stateBefore);
  expect((await readdir(join(dir, 'documents'))).sort()).toEqual(documentsBefore);
  expect((await readdir(join(dir, 'media'))).sort()).toEqual(mediaBefore);
  expect(runtime.store.get('maintenance', 'active')).toBeUndefined();
});

it('rejects overlapping restores while preserving the active restoration', async () => {
  const validated = await runtime.backups.validate(await archive());
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = runtime.backups.create.bind(runtime.backups);
  vi.spyOn(runtime.backups, 'create').mockImplementation(async () => {
    await barrier;
    return original();
  });
  const first = runtime.backups.apply(validated.id);
  try {
    await expect(runtime.backups.apply(validated.id)).rejects.toThrow('正在进行');
  } finally {
    release();
  }
  expect((await first).restored).toBe(true);
  expect(runtime.store.get('maintenance', 'active')).toBeUndefined();
});

it('cancels archive generation without publishing a backup or leaving a temporary file', async () => {
  const bytes = randomBytes(12 * 1024 * 1024);
  await writeFile(join(dir, 'documents', 'large.bin'), bytes);
  runtime.store.put('originalDocuments', 'large-document', { filename: 'large.bin' });

  const controller = new AbortController();
  const cancellation = setTimeout(() => controller.abort(), 20);
  try {
    await expect(runtime.backups.create({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  } finally {
    clearTimeout(cancellation);
  }

  expect(runtime.store.list('backups')).toHaveLength(0);
  expect(await readdir(join(dir, 'backups'))).toEqual([]);
});

it('removes the renamed archive if the lease expires before recording it', async () => {
  let checks = 0;
  await expect(
    runtime.backups.create({
      beforeCommit: () => {
        if (++checks === 2) throw new Error('任务执行权已失效');
      },
    }),
  ).rejects.toThrow('任务执行权已失效');

  expect(runtime.store.list('backups')).toHaveLength(0);
  expect(await readdir(join(dir, 'backups'))).toEqual([]);
});

it('cancels archive validation during real asset decompression without writing restore state', async () => {
  const bytes = randomBytes(12 * 1024 * 1024);
  await writeFile(join(dir, 'documents', 'large.bin'), bytes);
  runtime.store.put('originalDocuments', 'large-document', { filename: 'large.bin' });
  const archiveBytes = await archive();

  const controller = new AbortController();
  const cancellation = setTimeout(() => controller.abort(), 20);
  try {
    await expect(
      runtime.backups.validate(archiveBytes, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    clearTimeout(cancellation);
  }

  expect(runtime.store.list('restores')).toHaveLength(0);
  expect(await readdir(join(dir, 'restores'))).toEqual([]);
});
