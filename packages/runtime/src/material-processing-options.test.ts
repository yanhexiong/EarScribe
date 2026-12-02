import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, type Runtime } from './runtime.js';
import {
  materialProcessingOptionsSchema,
  readMaterialProcessingOptions,
  readMaterialProcessingOptionsForRevisions,
  saveMaterialProcessingOptions,
} from './material-processing-options.js';

describe('per-material processing options', () => {
  let dir: string | undefined;
  let runtime: Runtime | undefined;

  afterEach(async () => {
    runtime?.store.close();
    runtime = undefined;
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('isolates revision settings, inherits them to child revisions, and falls back for other materials', async () => {
    dir = await mkdtemp(join(tmpdir(), 'listening-material-options-'));
    runtime = await createRuntime(dir);
    const first = runtime.app.createMaterial({ title: 'First', initialText: 'One sentence.' });
    const second = runtime.app.createMaterial({
      title: 'Second',
      initialText: 'Another sentence.',
    });
    const options = {
      splitOnCommas: false,
      maxSentenceWords: 9,
      audio: {
        enabled: true,
        minSilenceMs: 5000,
        noiseDb: -45,
        paddingMs: 250,
        defaultAction: 'keep' as const,
      },
    };

    saveMaterialProcessingOptions(runtime, first.revision!.id, options);
    expect(readMaterialProcessingOptions(runtime, first.revision!.id)).toEqual(options);
    expect(readMaterialProcessingOptions(runtime, second.revision!.id).maxSentenceWords).toBe(25);
    expect(runtime.store.get('textProcessing', 'config')).toBeUndefined();

    const child = runtime.app.createRevision(first.material.id, {
      correctedText: first.revision!.correctedText,
      transcriptKind: 'edited',
      segments: first.segments.map((segment) => ({
        text: segment.text,
        textStartOffset: segment.textStartOffset,
        textEndOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        alignmentStatus: segment.alignmentStatus,
      })),
    });
    expect(readMaterialProcessingOptions(runtime, child.id)).toEqual(options);
  });

  it('resolves multiple descendant revisions in one metadata read and shares ancestor lookups', async () => {
    dir = await mkdtemp(join(tmpdir(), 'listening-batch-options-'));
    runtime = await createRuntime(dir);
    const material = runtime.app.createMaterial({ title: 'Lineage', initialText: 'One sentence.' });
    const options = { splitOnCommas: false, maxSentenceWords: 9 };
    saveMaterialProcessingOptions(runtime, material.revision!.id, options);
    const child = runtime.app.createRevision(material.material.id, {
      correctedText: 'One sentence.',
      transcriptKind: 'edited',
      segments: material.segments.map((segment) => ({
        text: segment.text,
        textStartOffset: segment.textStartOffset,
        textEndOffset: segment.textEndOffset,
        alignmentStatus: segment.alignmentStatus,
      })),
    });
    const grandchild = runtime.app.createRevision(material.material.id, {
      correctedText: 'One sentence.',
      transcriptKind: 'edited',
      segments: material.segments.map((segment) => ({
        text: segment.text,
        textStartOffset: segment.textStartOffset,
        textEndOffset: segment.textEndOffset,
        alignmentStatus: segment.alignmentStatus,
      })),
    });
    const read = vi.spyOn(runtime.store, 'read');
    const get = vi.spyOn(runtime.store, 'get');
    const result = readMaterialProcessingOptionsForRevisions(runtime, [
      child.id,
      grandchild.id,
      child.id,
    ]);
    expect(result.size).toBe(2);
    expect(result.get(child.id)).toMatchObject(options);
    expect(result.get(grandchild.id)).toMatchObject(options);
    expect(read).toHaveBeenCalledTimes(1);
    expect(
      get.mock.calls.filter(
        ([collection, id]) =>
          collection === 'materialProcessingOptions' && id === material.revision!.id,
      ),
    ).toHaveLength(1);
    const originalEnabled = result.get(grandchild.id)!.audio!.enabled;
    result.get(child.id)!.audio!.enabled = !originalEnabled;
    expect(result.get(grandchild.id)!.audio!.enabled).toBe(originalEnabled);
  });

  it('rejects invalid long-sentence thresholds and malformed audio options', () => {
    expect(() =>
      materialProcessingOptionsSchema.parse({ splitOnCommas: true, maxSentenceWords: 0 }),
    ).toThrow();
    expect(() =>
      materialProcessingOptionsSchema.parse({ splitOnCommas: true, maxSentenceWords: 201 }),
    ).toThrow();
    expect(() =>
      materialProcessingOptionsSchema.parse({
        splitOnCommas: true,
        maxSentenceWords: 25,
        audio: {
          enabled: true,
          minSilenceMs: 1000,
          noiseDb: -40,
          paddingMs: 600,
          defaultAction: 'skip',
        },
      }),
    ).toThrow();
  });
});
