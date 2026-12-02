import { z } from 'zod';
import { ACCELERATED_SPEECH_FORMATS, LOCAL_SPEECH_MODEL_IDS } from '@listening/contracts';
import { materialProcessingOptionsSchema } from './material-processing-options.js';
import { translationImportOptionsSchema } from './translation-import-input.js';

export const localTranscriptionInputSchema = z
  .object({
    materialId: z.string().min(1).max(300),
    baseRevisionId: z.string().min(1).max(300).optional(),
    modelId: z.enum(LOCAL_SPEECH_MODEL_IDS),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    language: z.enum(['en', 'zh', 'auto']).default('en'),
    keepTranslations: z.boolean().optional(),
    processingOptions: materialProcessingOptionsSchema.partial().optional(),
    translation: translationImportOptionsSchema.optional(),
  })
  .strict()
  .refine((value) => value.endMs > value.startMs, {
    message: '转写结束位置必须晚于开始位置',
    path: ['endMs'],
  })
  .refine((value) => value.modelId !== 'small.en' || value.language !== 'zh', {
    message: 'small.en 仅支持英语，请选择英语或切换 large-v3-turbo。',
    path: ['language'],
  });
export const localModelDownloadInputSchema = z
  .object({
    modelId: z.enum(LOCAL_SPEECH_MODEL_IDS),
    format: z.enum(ACCELERATED_SPEECH_FORMATS).optional(),
  })
  .strict();
