import {
  materialProcessingOptionsSchema,
  readTextProcessingConfig,
  resolveMaterialProcessingOptions,
  type Runtime,
} from '@listening/runtime';
import type { MaterialProcessingOptions, TextProcessingConfig } from '@listening/contracts';
import { createDefaultTextParser, type ParsedDocument } from '@listening/materials';
import { normalizeWhisperWords, type TimedWordNormalization } from './local-transcription-words.js';
import type {
  LocalTranscriptionProgress,
  ParsedLocalTranscriptionInput,
  TranscriptionResponse,
} from './local-transcription-recognition.js';

export interface PreparedLocalTranscript {
  transcription: TranscriptionResponse;
  document: ParsedDocument;
  normalizedWords: TimedWordNormalization['words'];
  processingConfig: TextProcessingConfig;
  processingOptions: MaterialProcessingOptions;
  detectedLanguage: string;
}

export interface PrepareLocalTranscriptInput {
  runtime: Runtime;
  input: ParsedLocalTranscriptionInput;
  sourceRevisionId?: string;
  transcription: TranscriptionResponse;
  clipOffsetMs: number;
  progress: LocalTranscriptionProgress;
}

/** Parses the recognition result and normalizes its word timings for review. */
export async function prepareLocalTranscript(
  input: PrepareLocalTranscriptInput,
): Promise<PreparedLocalTranscript> {
  const { runtime, transcription, input: task, sourceRevisionId, clipOffsetMs, progress } = input;
  progress('split-local-transcript', '整理识别文本', '正在准备句子与时间信息。');
  const processingConfig = readTextProcessingConfig(runtime);
  const inheritedOptions = resolveMaterialProcessingOptions(
    runtime,
    sourceRevisionId,
    undefined,
    processingConfig,
  );
  const processingOptions = materialProcessingOptionsSchema.parse({
    ...inheritedOptions,
    ...task.processingOptions,
    audio: task.processingOptions?.audio ?? inheritedOptions.audio,
  });
  const document = await createDefaultTextParser().parse({
    format: 'text',
    filename: 'local-transcription.txt',
    content: transcription.text,
  });
  const normalized = normalizeWhisperWords(
    transcription.words,
    transcription.text,
    task.endMs - task.startMs,
    clipOffsetMs,
  );
  if (normalized.clippedCount || normalized.discardedCount)
    progress(
      'validate-local-timestamps',
      '检查词级时间戳',
      `已修正 ${normalized.clippedCount} 个轻微越界时间，忽略 ${normalized.discardedCount} 个纯标点词。`,
    );

  return {
    transcription,
    document,
    normalizedWords: normalized.words,
    processingConfig,
    processingOptions,
    detectedLanguage: transcription.language ?? task.language,
  };
}
