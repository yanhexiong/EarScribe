import { createDefaultTextParser } from '@listening/materials';
import type { TranslationImportTaskOutput } from '@listening/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobContext } from './job-context.js';

const revisionMetadataMock = vi.hoisted(() => vi.fn());
vi.mock('@listening/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@listening/runtime')>();
  return { ...actual, revisionMetadata: revisionMetadataMock };
});

import { runTranslationImport } from './translation-import.js';

function createContext() {
  const checkpoints = new Map<string, unknown>();
  const output: TranslationImportTaskOutput = {
    revisionId: 'revision-a',
    filledCount: 1,
    replacedCount: 0,
    keptCount: 0,
    conflictCount: 0,
    noCueCount: 0,
    unmatchedCues: [],
  };
  let insideTransaction = false;
  const app = {
    captureTranslationImportSnapshot: vi.fn(() => ({
      revisionId: 'revision-a',
      revisionVersion: 4,
      translationVersions: { segment_a: null },
    })),
    getMaterialDetail: vi.fn(() => ({ material: { sourceUrl: null } })),
    importRevisionTranslations: vi.fn(() => {
      expect(insideTransaction).toBe(true);
      return output;
    }),
  };
  const context = {
    runtime: {
      app,
      dir: '/tmp',
      jobs: {
        assertActive: vi.fn(),
        getCheckpoint: vi.fn((_id: string, key: string) => checkpoints.get(key)),
      },
      store: {
        transaction: <T>(operation: () => T) => {
          insideTransaction = true;
          try {
            return operation();
          } finally {
            insideTransaction = false;
          }
        },
      },
    },
    adapters: { parser: createDefaultTextParser() },
    job: {
      id: 'job-a',
      runId: 'run-a',
      type: 'translation_import',
      input: {
        revisionId: 'revision-a',
        source: {
          kind: 'subtitle_file',
          fileName: 'bilingual.srt',
          text: '1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n',
        },
      },
      checkpoints: {},
    },
    stopRequested: false,
    checkpoint: vi.fn((key: string, value: unknown) => {
      if (key === 'translationImportOutput') expect(insideTransaction).toBe(true);
      checkpoints.set(key, value);
    }),
    progress: vi.fn(),
    finishStep: vi.fn(),
  } as unknown as JobContext;
  return { context, app, checkpoints, output };
}

describe('translation import task', () => {
  beforeEach(() =>
    revisionMetadataMock.mockReturnValue({ id: 'revision-a', materialId: 'material-a' }),
  );

  it('writes only parsed Chinese cues against the captured revision snapshot', async () => {
    const { context, app, checkpoints, output } = createContext();
    const result = await runTranslationImport(context, 'revision-a', {
      source: {
        kind: 'subtitle_file',
        fileName: 'bilingual.srt',
        text: '1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n',
      },
    });

    expect(result).toEqual(output);
    expect(app.importRevisionTranslations).toHaveBeenCalledWith(
      'revision-a',
      [{ text: '对。', timeStartMs: 0, timeEndMs: 1000 }],
      'empty_only',
      { kind: 'subtitle_file', fileName: 'bilingual.srt' },
      { segment_a: null },
      4,
    );
    expect(checkpoints.get('translationImportOutput')).toEqual(output);
  });

  it('reuses the committed result checkpoint on task retry', async () => {
    const { context, app, checkpoints, output } = createContext();
    checkpoints.set('translationImportOutput', output);

    const result = await runTranslationImport(context, 'revision-a', {
      source: {
        kind: 'subtitle_file',
        fileName: 'bilingual.srt',
        text: '1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n',
      },
    });

    expect(result).toEqual(output);
    expect(app.importRevisionTranslations).not.toHaveBeenCalled();
  });
});
