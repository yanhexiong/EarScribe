import {
  defaultTextProcessingConfig,
  type ImportParsingOptions,
  type TextProcessingConfig,
} from '@listening/contracts';
import { processTextDocument } from './text-processing.js';
import type { ParsedDocument } from './types.js';

export function applyImportDocumentOptions(
  document: ParsedDocument,
  options?: ImportParsingOptions,
  config: TextProcessingConfig = defaultTextProcessingConfig,
): ParsedDocument {
  if (!options) return document;
  const parsed = options.splitSentences
    ? processTextDocument(document, config, { split: true })
    : document;
  if (options.preserveSpeakers !== false && options.preserveTimestamps !== false) return parsed;
  const segments = parsed.segments
    .filter((segment) => options.preserveSpeakers !== false || segment.metadata?.key !== 'speaker')
    .map((segment, ordinal) => ({
      ...segment,
      ordinal,
      ...(options.preserveTimestamps === false
        ? {
            timeStartMs: null,
            timeEndMs: null,
            alignmentStatus: 'needs_review' as const,
            confidence: null,
          }
        : {}),
    }));
  return { ...parsed, segments };
}
