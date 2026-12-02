import type { TranslationImportOptions, TranslationImportTaskInput } from '@listening/contracts';
import { z } from 'zod';
import { subtitleRegionSchema } from './subtitle-region-schema.js';

const overwriteSchema = z
  .enum(['empty_only', 'replace_subtitle_and_model', 'replace_all'])
  .default('empty_only');

export const translationImportSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('subtitle_file'),
      fileName: z.string().trim().min(1).max(255),
      text: z.string().min(1).max(20_000_000),
    })
    .strict()
    .refine((input) => /\.(?:srt|vtt|ass)$/iu.test(input.fileName), {
      message: '请选择 SRT、VTT 或 ASS 字幕文件',
      path: ['fileName'],
    }),
  z
    .object({
      kind: z.literal('caption_track'),
      trackLanguage: z.string().trim().min(1).max(80),
      bucket: z.enum(['subtitles', 'automatic_captions']),
      format: z.string().trim().min(1).max(40),
    })
    .strict(),
  z
    .object({
      kind: z.literal('ocr'),
      engine: z.enum(['api', 'local_bilingual']),
      region: subtitleRegionSchema,
      sampleFps: z.union([z.literal(2), z.literal(4), z.literal(8)]),
      rangeStartMs: z.number().int().nonnegative().nullable(),
      rangeEndMs: z.number().int().positive().nullable(),
    })
    .strict()
    .refine(
      (input) =>
        input.rangeStartMs === null ||
        input.rangeEndMs === null ||
        input.rangeEndMs > input.rangeStartMs,
      '结束时间必须晚于开始时间',
    ),
]);

export const translationImportOptionsSchema = z
  .object({
    source: translationImportSourceSchema,
    overwrite: overwriteSchema,
  })
  .strict() satisfies z.ZodType<TranslationImportOptions>;

const expectedTranslationVersionsSchema = z.record(
  z.string().min(1),
  z.number().int().nonnegative().nullable(),
);

/** Worker task input includes snapshots captured before subtitle acquisition starts. */
export const translationImportTaskInputSchema = z
  .object({
    revisionId: z.string().min(1),
    source: translationImportSourceSchema,
    overwrite: overwriteSchema,
    expectedTranslationVersions: expectedTranslationVersionsSchema.optional(),
    expectedRevisionVersion: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      Boolean(input.expectedTranslationVersions) !==
      (input.expectedRevisionVersion !== undefined)
    )
      context.addIssue({
        code: 'custom',
        path: ['expectedRevisionVersion'],
        message: '译文导入快照必须同时包含原文版本和译文版本。',
      });
  }) satisfies z.ZodType<TranslationImportTaskInput>;

export type { TranslationImportOptions, TranslationImportTaskInput } from '@listening/contracts';
