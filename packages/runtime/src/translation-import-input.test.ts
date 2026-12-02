import { describe, expect, it } from 'vitest';
import {
  translationImportOptionsSchema,
  translationImportTaskInputSchema,
} from './translation-import-input.js';

const fileSource = {
  kind: 'subtitle_file' as const,
  fileName: 'zh.srt',
  text: '1\n00:00:00,000 --> 00:00:01,000\n对。',
};

describe('translation import schemas', () => {
  it('defaults overwrite mode and rejects an OCR engine that cannot return Chinese', () => {
    expect(translationImportOptionsSchema.parse({ source: fileSource }).overwrite).toBe(
      'empty_only',
    );
    expect(
      translationImportOptionsSchema.safeParse({
        source: {
          kind: 'ocr',
          engine: 'local_english',
          region: { top: 0.7, bottom: 1, left: 0, right: 1 },
          sampleFps: 2,
          rangeStartMs: null,
          rangeEndMs: null,
        },
      }).success,
    ).toBe(false);
    expect(
      translationImportOptionsSchema.safeParse({
        source: { ...fileSource, fileName: 'zh.ssa' },
      }).success,
    ).toBe(false);
  });

  it('accepts the worker task snapshot fields and rejects incomplete snapshot pairs', () => {
    const task = translationImportTaskInputSchema.parse({
      revisionId: 'revision-a',
      source: fileSource,
      expectedTranslationVersions: { segment_a: null },
      expectedRevisionVersion: 3,
    });
    expect(task.overwrite).toBe('empty_only');
    expect(
      translationImportTaskInputSchema.safeParse({
        revisionId: 'revision-a',
        source: fileSource,
        expectedRevisionVersion: 3,
      }).success,
    ).toBe(false);
  });
});
