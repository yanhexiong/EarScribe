import { z } from 'zod';
import { translationImportOptionsSchema } from './translation-import-input.js';
import { subtitleRegionSchema } from './subtitle-region-schema.js';
export { subtitleRegionSchema } from './subtitle-region-schema.js';
export const transcriptionSettingsSchema = z.object({
  language: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/u)
    .default('en'),
  chunkSeconds: z.number().int().min(30).max(120).default(120),
});
export const subtitlePreviewSchema = z
  .object({
    engine: z.enum(['api', 'local_english', 'local_bilingual']).optional(),
    region: subtitleRegionSchema,
    lineFilter: z.enum(['english', 'all']),
    timestampsMs: z.array(z.number().int().nonnegative()).min(1).max(8),
  })
  .strict();
export const subtitleTaskSchema = z
  .object({
    materialId: z.string().min(1),
    baseRevisionId: z.string().nullable(),
    engine: z.enum(['api', 'local_english', 'local_bilingual']).optional(),
    region: subtitleRegionSchema,
    lineFilter: z.enum(['english', 'all']),
    sampleFps: z.union([z.literal(2), z.literal(4), z.literal(8)]),
    rangeStartMs: z.number().int().nonnegative().nullable(),
    rangeEndMs: z.number().int().positive().nullable(),
    segmentation: z.enum(['sentence', 'cue']),
    timing: z.enum(['align', 'subtitle']),
    chineseAsTranslation: z.boolean().default(true),
    keepTranslations: z.boolean().optional(),
    translation: translationImportOptionsSchema.optional(),
    boundaryPadding: z
      .object({
        startMs: z.number().int().min(0).max(500),
        endMs: z.number().int().min(0).max(500),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (i) => i.rangeEndMs === null || i.rangeEndMs > (i.rangeStartMs ?? 0),
    '结束时间必须晚于开始时间',
  );
export const translationGenerateSchema = z
  .object({
    scope: z.enum(['missing', 'model']),
    segmentIds: z.array(z.string().min(1)).min(1).optional(),
    includeExcluded: z.boolean().optional(),
  })
  .strict()
  .refine((input) => !input.includeExcluded || input.segmentIds, '补译字幕必须指定句子');
const minutes = z.number().positive().max(600);
export const shelfExportSchema = z
  .object({
    rootEntryId: z.string().min(1).nullable().optional(),
    entryIds: z
      .array(z.string().min(1))
      .min(1)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, '单元不可重复'),
    mode: z.enum(['cloze', 'sentence']),
    missingExercise: z.enum(['skip', 'sentence']),
    split: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('unit'), maxMinutes: minutes.nullable() }).strict(),
      z
        .object({
          kind: z.literal('section'),
          level: z.union([z.number().int().min(1).max(30), z.literal('deepest')]),
          maxMinutes: minutes.nullable(),
        })
        .strict(),
      z
        .object({ kind: z.literal('duration'), targetMinutes: minutes, crossSections: z.boolean() })
        .strict(),
      z
        .object({
          kind: z.literal('daily'),
          minutesPerDay: z.number().int().min(1).max(600),
          crossSections: z.boolean().default(true),
        })
        .strict(),
    ]),
    audio: z
      .object({
        enabled: z.boolean().optional(),
        pauseSeconds: z.number().min(0).max(120),
        repeat: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        speed: z.number().min(0.5).max(2),
        includeOriginal: z.boolean(),
        sentenceClips: z.boolean(),
      })
      .strict(),
    document: z
      .object({
        format: z.enum(['docx', 'pdf']),
        title: z.string().trim().min(1).max(200),
        answers: z.enum(['appendix', 'after_each', 'separate']),
        includeTranscript: z.boolean(),
        layout: z.enum(['sentences', 'passage']).default('sentences'),
      })
      .strict(),
    translation: z
      .object({
        include: z.enum(['none', 'answers', 'handout']),
        missing: z.enum(['model', 'blank']),
        layout: z.enum(['interleaved', 'columns']),
      })
      .strict(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.document.layout === 'passage' && input.translation.layout === 'columns')
      context.addIssue({
        code: 'custom',
        path: ['translation', 'layout'],
        message: '段落排版不支持分栏译文，请改用句句排版或选择行间译文。',
      });
  });
