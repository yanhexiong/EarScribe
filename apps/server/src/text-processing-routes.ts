import type { RouteRegistrar as Route } from './route-adapter.js';
import type { SegmentMetadata, TextProcessingConfig } from '@listening/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createDefaultTextParser, processTextDocument } from '@listening/materials';
import {
  materialProcessingOptionsSchema,
  readTextProcessingConfig,
  saveTextProcessingConfig,
  textProcessingConfigInputSchema,
  type Runtime,
} from '@listening/runtime';

const previewConfigSchema = z
  .object({
    splitOnCommas: z.boolean().optional(),
    maxSentenceWords: textProcessingConfigInputSchema.shape.maxSentenceWords,
    rules: textProcessingConfigInputSchema.shape.rules,
  })
  .strict();

const previewRequestSchema = z
  .object({
    text: z.string().max(2 * 1024 * 1024),
    split: z.boolean().optional(),
    processingOptions: materialProcessingOptionsSchema.optional(),
    config: previewConfigSchema.optional(),
  })
  .strict();

export function registerTextProcessingRoutes(route: Route, runtime: Runtime): void {
  route('GET', '/text-processing', () => readTextProcessingConfig(runtime));

  route('PUT', '/text-processing', (request) => {
    const body = z
      .object({
        expectedVersion: z.number().int().positive(),
        splitOnCommas: z.boolean(),
        maxSentenceWords: textProcessingConfigInputSchema.shape.maxSentenceWords,
        rules: textProcessingConfigInputSchema.shape.rules,
        audio: textProcessingConfigInputSchema.shape.audio,
      })
      .strict()
      .parse(request.body ?? {});
    return saveTextProcessingConfig(runtime, body);
  });

  route(
    'POST',
    '/text-processing/preview',
    async (request) => {
      const input = previewRequestSchema.parse(request.body ?? {});
      const saved = readTextProcessingConfig(runtime);
      const config: TextProcessingConfig = {
        ...saved,
        ...(input.config
          ? {
              splitOnCommas: input.config.splitOnCommas ?? saved.splitOnCommas,
              maxSentenceWords: input.config.maxSentenceWords ?? saved.maxSentenceWords ?? 25,
              rules: input.config.rules,
            }
          : {}),
        ...(input.processingOptions
          ? {
              splitOnCommas: input.processingOptions.splitOnCommas,
              maxSentenceWords: input.processingOptions.maxSentenceWords,
              rules: saved.rules,
              ...(input.processingOptions.audio ? { audio: input.processingOptions.audio } : {}),
            }
          : {}),
      };
      const parsed = await createDefaultTextParser().parse({ format: 'text', content: input.text });
      const processed = processTextDocument(parsed, config, { split: input.split });
      const visibleSegments = processed.segments.map((segment) => ({
        text: segment.text,
        ...(segment.metadata ? { metadata: segment.metadata } : {}),
        ...(segment.timeStartMs !== null ? { timeStartMs: segment.timeStartMs } : {}),
        ...(segment.timeEndMs !== null ? { timeEndMs: segment.timeEndMs } : {}),
      }));
      const metadata: SegmentMetadata[] = processed.segments.flatMap((segment) =>
        segment.metadata ? [segment.metadata] : [],
      );
      const bodyText = processed.segments
        .filter((segment) => !segment.excludedFromExercises)
        .map((segment) => segment.text)
        .join('\n');
      return {
        bodyText,
        metadata,
        segments: visibleSegments,
        warnings: processed.warnings.map((warning) => warning.message),
      };
    },
    { processingTimeoutMs: 30_000 },
  );
}
