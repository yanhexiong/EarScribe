import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { SqliteStore } from '@listening/storage';
import { createRuntime, type Runtime } from './runtime.js';
import { readTextProcessingConfig, saveTextProcessingConfig } from './text-processing-config.js';

describe('versioned text-processing configuration', () => {
  let store: SqliteStore<Record<string, never>> | undefined;
  const runtime = () => ({ store: store! }) as unknown as Runtime;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it('returns the default rules before the first save and persists a versioned update', () => {
    store = new SqliteStore(':memory:', () => ({}));
    const defaults = readTextProcessingConfig(runtime());
    expect(defaults).toMatchObject({
      schemaVersion: 1,
      version: 1,
      splitOnCommas: true,
      maxSentenceWords: 25,
    });
    expect(defaults.rules[0]).toMatchObject({
      id: 'speaker-heading',
      enabled: true,
      scope: 'segment_start',
      match: { type: 'speaker_header' },
      metadataKey: 'speaker',
    });
    expect(store.get('textProcessing', 'config')).toBeUndefined();

    const saved = saveTextProcessingConfig(runtime(), {
      expectedVersion: 1,
      splitOnCommas: false,
      rules: defaults.rules,
    });
    expect(saved).toMatchObject({ version: 2, splitOnCommas: false });
    expect(readTextProcessingConfig(runtime())).toEqual(saved);
    expect(store.get('textProcessing', 'config')).toEqual(saved);
  });

  it('defaults legacy configs to 25 and preserves a saved threshold when an older client omits it', () => {
    store = new SqliteStore(':memory:', () => ({}));
    const defaults = readTextProcessingConfig(runtime());
    store.put('textProcessing', 'config', {
      schemaVersion: 1,
      version: 2,
      splitOnCommas: true,
      rules: defaults.rules,
    });
    expect(readTextProcessingConfig(runtime()).maxSentenceWords).toBe(25);

    const configured = saveTextProcessingConfig(runtime(), {
      expectedVersion: 2,
      splitOnCommas: true,
      maxSentenceWords: 6,
      rules: defaults.rules,
    });
    const olderClient = saveTextProcessingConfig(runtime(), {
      expectedVersion: configured.version,
      splitOnCommas: false,
      rules: configured.rules,
    });
    expect(olderClient).toMatchObject({ maxSentenceWords: 6, splitOnCommas: false });
  });

  it('rejects stale versions without overwriting the winning configuration', () => {
    store = new SqliteStore(':memory:', () => ({}));
    const initial = readTextProcessingConfig(runtime());
    saveTextProcessingConfig(runtime(), {
      expectedVersion: initial.version,
      splitOnCommas: false,
      rules: initial.rules,
    });

    expect(() =>
      saveTextProcessingConfig(runtime(), {
        expectedVersion: initial.version,
        splitOnCommas: true,
        rules: [],
      }),
    ).toThrow('已被其他操作修改');
    expect(readTextProcessingConfig(runtime())).toMatchObject({ version: 2, splitOnCommas: false });
  });

  it('strictly rejects duplicate IDs, arbitrary regex fields, invalid match data, and oversized rule sets', () => {
    store = new SqliteStore(':memory:', () => ({}));
    const initial = readTextProcessingConfig(runtime());
    const valid = {
      id: 'prefix-rule',
      name: 'Opening note',
      enabled: true,
      scope: 'document_start',
      match: { type: 'prefix', text: 'Intro:' },
      metadataKey: 'speaker',
    };
    const invalidRules: unknown[][] = [
      [valid, valid],
      [{ ...valid, match: { type: 'prefix', text: ' ' } }],
      [{ ...valid, match: { type: 'leading_lines', lineCount: 11 } }],
      [{ ...valid, match: { type: 'prefix', text: 'Intro:', regex: '^Intro' } }],
      [{ ...valid, metadataKey: 'x'.repeat(81) }],
      [{ ...valid, id: 'Upper-Case-ID' }],
      Array.from({ length: 101 }, (_, index) => ({ ...valid, id: `rule-${index}` })),
    ];

    for (const rules of invalidRules) {
      expect(() =>
        saveTextProcessingConfig(runtime(), {
          expectedVersion: initial.version,
          splitOnCommas: true,
          rules: rules as never,
        }),
      ).toThrow();
    }
    expect(readTextProcessingConfig(runtime())).toEqual(initial);
  });

  it('includes the versioned config in learning-data backup and restores it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'listening-text-processing-backup-'));
    let isolated: Runtime | undefined;
    try {
      isolated = await createRuntime(dir);
      const initial = readTextProcessingConfig(isolated);
      const saved = saveTextProcessingConfig(isolated, {
        expectedVersion: initial.version,
        splitOnCommas: false,
        rules: [],
      });

      const record = await isolated.backups.create();
      const bytes = await readFile(join(dir, 'backups', record.filename));
      const zip = await JSZip.loadAsync(bytes);
      const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as {
        snapshot: { records: Array<{ collection: string; id: string; json: string }> };
      };
      expect(manifest.snapshot.records).toContainEqual({
        collection: 'textProcessing',
        id: 'config',
        json: JSON.stringify(saved),
      });

      saveTextProcessingConfig(isolated, {
        expectedVersion: saved.version,
        splitOnCommas: true,
        rules: saved.rules,
      });
      const validated = await isolated.backups.validate(bytes);
      await isolated.backups.apply(validated.id);
      expect(readTextProcessingConfig(isolated)).toEqual(saved);
    } finally {
      isolated?.store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
