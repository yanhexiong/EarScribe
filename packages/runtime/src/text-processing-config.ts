import {
  defaultTextProcessingConfig,
  type TextCleanupRule,
  type TextProcessingConfig,
} from '@listening/contracts';
import { DomainError } from '@listening/domain';
import { z } from 'zod';
import type { Runtime } from './runtime.js';

const idSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/u);
export const audioProcessingConfigSchema = z
  .object({
    enabled: z.boolean(),
    minSilenceMs: z.number().int().min(1000).max(60000),
    noiseDb: z.number().min(-80).max(-10),
    paddingMs: z.number().int().min(0).max(1000),
    defaultAction: z.enum(['skip', 'keep']),
  })
  .strict()
  .refine(
    (value) => value.paddingMs * 2 < value.minSilenceMs,
    '两侧保留时间之和必须小于最短静音时长',
  );
const metadataKeySchema = z.string().trim().min(1).max(80);
const maxSentenceWordsSchema = z.number().int().min(1).max(200);
const matchSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('prefix'), text: z.string().trim().min(1).max(5000) }).strict(),
  z
    .object({
      type: z.literal('leading_lines'),
      text: z.string().trim().min(1).max(5000).optional(),
      lineCount: z.number().int().min(1).max(10),
    })
    .strict(),
  z.object({ type: z.literal('speaker_header') }).strict(),
]);

export const textCleanupRuleSchema = z
  .object({
    id: idSchema,
    name: z.string().trim().min(1).max(160),
    enabled: z.boolean(),
    scope: z.enum(['document_start', 'segment_start']),
    match: matchSchema,
    metadataKey: metadataKeySchema,
  })
  .strict();

const uniqueRules = (rules: TextCleanupRule[], context: z.RefinementCtx) => {
  const seen = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (seen.has(rule.id))
      context.addIssue({
        code: 'custom',
        path: [index, 'id'],
        message: '规则 ID 不能重复',
      });
    seen.add(rule.id);
  }
};

export const textProcessingConfigInputSchema = z
  .object({
    splitOnCommas: z.boolean(),
    maxSentenceWords: maxSentenceWordsSchema.optional(),
    audio: audioProcessingConfigSchema.optional(),
    rules: z.array(textCleanupRuleSchema).max(100).superRefine(uniqueRules),
  })
  .strict();

export const textProcessingConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    version: z.number().int().positive(),
    splitOnCommas: z.boolean(),
    maxSentenceWords: maxSentenceWordsSchema.default(25),
    audio: audioProcessingConfigSchema.optional(),
    rules: z.array(textCleanupRuleSchema).max(100).superRefine(uniqueRules),
  })
  .strict();

export class TextProcessingConfigConflictError extends DomainError {
  constructor() {
    super('conflict', '文字处理规则已被其他操作修改，请刷新后重试');
  }
}

export function readTextProcessingConfig(runtime: Runtime): TextProcessingConfig {
  const stored = runtime.store.get('textProcessing', 'config');
  if (stored === undefined) return structuredClone(defaultTextProcessingConfig);
  return textProcessingConfigSchema.parse(stored);
}

export function saveTextProcessingConfig(
  runtime: Runtime,
  input: {
    expectedVersion: number;
    splitOnCommas: boolean;
    maxSentenceWords?: number;
    rules: TextCleanupRule[];
    audio?: TextProcessingConfig['audio'];
  },
): TextProcessingConfig {
  const parsedInput = z
    .object({
      expectedVersion: z.number().int().positive(),
      splitOnCommas: z.boolean(),
      maxSentenceWords: maxSentenceWordsSchema.optional(),
      audio: audioProcessingConfigSchema.optional(),
      rules: textProcessingConfigInputSchema.shape.rules,
    })
    .strict()
    .parse(input);
  return runtime.store.transaction(() => {
    const current = readTextProcessingConfig(runtime);
    if (parsedInput.expectedVersion !== current.version)
      throw new TextProcessingConfigConflictError();
    const next = textProcessingConfigSchema.parse({
      schemaVersion: 1,
      version: current.version + 1,
      splitOnCommas: parsedInput.splitOnCommas,
      maxSentenceWords: parsedInput.maxSentenceWords ?? current.maxSentenceWords ?? 25,
      rules: parsedInput.rules,
      ...((parsedInput.audio ?? current.audio)
        ? { audio: parsedInput.audio ?? current.audio }
        : {}),
    });
    runtime.store.put('textProcessing', 'config', next);
    return structuredClone(next);
  });
}
