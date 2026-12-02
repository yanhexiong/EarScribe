import { z } from 'zod';
import type { TextParserPort } from '@listening/materials';
import {
  importRuleIdSchema,
  importLanguageSchema,
  importParsingOptionsSchema,
  importContentTypeSchema,
  translationImportOptionsSchema,
  type Job,
  type Runtime,
  type VideoPreparationProgress,
} from '@listening/runtime';

export const localImportInputSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    collectionId: z.string().min(1).max(200).nullable().optional(),
    importRuleId: importRuleIdSchema.nullable().optional(),
    importOptions: z
      .object({
        language: importLanguageSchema.optional(),
        parsingOptions: importParsingOptionsSchema.optional(),
        contentType: importContentTypeSchema.optional(),
      })
      .optional(),
    language: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/)
      .default('en'),
    format: z.enum(['auto', 'text', 'srt', 'vtt', 'ass', 'html', 'pdf', 'epub']).default('auto'),
    text: z
      .string()
      .max(2 * 1024 * 1024)
      .optional(),
    mediaKind: z.enum(['audio', 'video']).optional(),
    mediaUpload: z.string().uuid().optional(),
    documentUpload: z.string().uuid().optional(),
    translation: translationImportOptionsSchema.optional(),
    mediaName: z.string().max(255).optional(),
    documentName: z.string().max(255).optional(),
    examPackPath: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (!input.mediaUpload && !input.documentUpload && !input.text?.trim())
      ctx.addIssue({ code: 'custom', message: '请添加音频、视频、字幕、文档或粘贴原文' });
    if (input.documentUpload && input.text?.trim())
      ctx.addIssue({ code: 'custom', message: '文字文件与粘贴正文请选择一种' });
    if (input.mediaUpload && !input.mediaKind)
      ctx.addIssue({ code: 'custom', message: '请指定媒体类型' });
  });

export type LocalImportInput = z.infer<typeof localImportInputSchema>;

export interface LocalImportContext {
  runtime: Runtime;
  job: Job;
  parser: TextParserPort;
  input: LocalImportInput;
  signal: AbortSignal;
  active(): void;
  videoProgress(progress: VideoPreparationProgress): void;
}
