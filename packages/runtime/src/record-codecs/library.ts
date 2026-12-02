import type {
  AlignmentReview,
  Blank,
  Segment,
  ShelfExportOptions,
  ShelfExportRecord,
  ShelfExportSplit,
} from '@listening/contracts';
import type { RecordDecodeContext } from '@listening/storage';
import type { ExportPart, ExportSentence } from '../shelf-export-plan.js';
import type { StoredExport } from '../export-store.js';
import {
  boolean,
  finiteNumber,
  nonemptyString,
  nonnegativeInteger,
  nullableNumber,
  nullableString,
  object,
  oneOf,
  oneOfNumber,
  rows,
  string,
  stringArray,
  timestamp,
} from './common.js';

export function decodeStoredExport(value: unknown, context: RecordDecodeContext): StoredExport {
  const source = object(value, context, 'export');
  return {
    ...decodeShelfExportRecord(source, context),
    options: decodeOptions(source.options, context, 'options'),
    parts: rows(source.parts, context, 'parts', decodePart),
    warnings: stringArray(source.warnings, context, 'warnings'),
  };
}

export function decodeShelfExportRecord(
  value: unknown,
  context: RecordDecodeContext,
): ShelfExportRecord {
  const source = object(value, context, 'export');
  return {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    shelfId: nonemptyString(source.shelfId, context, 'shelfId'),
    jobId: nonemptyString(source.jobId, context, 'jobId'),
    status: oneOf(
      source.status,
      ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const,
      context,
      'status',
    ),
    title: string(source.title, context, 'title'),
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
    completedAt: nullableString(source.completedAt, context, 'completedAt'),
    fileName: nullableString(source.fileName, context, 'fileName'),
    sizeBytes:
      source.sizeBytes === null ? null : nonnegativeInteger(source.sizeBytes, context, 'sizeBytes'),
    partCount: nonnegativeInteger(source.partCount, context, 'partCount'),
    error: nullableString(source.error, context, 'error'),
  };
}

function decodeOptions(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ShelfExportOptions {
  const source = object(value, context, path);
  const audio = object(source.audio, context, `${path}.audio`);
  const document = object(source.document, context, `${path}.document`);
  const translation = object(source.translation, context, `${path}.translation`);
  return {
    ...source,
    ...(source.rootEntryId === undefined
      ? {}
      : { rootEntryId: nullableString(source.rootEntryId, context, `${path}.rootEntryId`) }),
    entryIds: stringArray(source.entryIds, context, `${path}.entryIds`),
    mode: oneOf(source.mode, ['cloze', 'sentence'] as const, context, `${path}.mode`),
    missingExercise: oneOf(
      source.missingExercise,
      ['skip', 'sentence'] as const,
      context,
      `${path}.missingExercise`,
    ),
    split: decodeSplit(source.split, context, `${path}.split`),
    audio: {
      ...audio,
      pauseSeconds: finiteNumber(audio.pauseSeconds, context, `${path}.audio.pauseSeconds`),
      repeat: oneOfNumber(audio.repeat, [1, 2, 3] as const, context, `${path}.audio.repeat`),
      speed: finiteNumber(audio.speed, context, `${path}.audio.speed`),
      includeOriginal: boolean(audio.includeOriginal, context, `${path}.audio.includeOriginal`),
      sentenceClips: boolean(audio.sentenceClips, context, `${path}.audio.sentenceClips`),
    },
    document: {
      ...document,
      format: oneOf(document.format, ['docx', 'pdf'] as const, context, `${path}.document.format`),
      title: string(document.title, context, `${path}.document.title`),
      layout: oneOf(
        document.layout ?? 'sentences',
        ['sentences', 'passage'] as const,
        context,
        `${path}.document.layout`,
      ),
      answers: oneOf(
        document.answers,
        ['appendix', 'after_each', 'separate'] as const,
        context,
        `${path}.document.answers`,
      ),
      includeTranscript: boolean(
        document.includeTranscript,
        context,
        `${path}.document.includeTranscript`,
      ),
    },
    translation: {
      ...translation,
      include: oneOf(
        translation.include,
        ['none', 'answers', 'handout'] as const,
        context,
        `${path}.translation.include`,
      ),
      missing: oneOf(
        translation.missing,
        ['model', 'blank'] as const,
        context,
        `${path}.translation.missing`,
      ),
      layout: oneOf(
        translation.layout,
        ['interleaved', 'columns'] as const,
        context,
        `${path}.translation.layout`,
      ),
    },
  };
}

function decodeSplit(value: unknown, context: RecordDecodeContext, path: string): ShelfExportSplit {
  const source = object(value, context, path);
  if (source.kind === 'unit')
    return {
      ...source,
      kind: 'unit',
      maxMinutes: nullableNumber(source.maxMinutes, context, `${path}.maxMinutes`),
    };
  if (source.kind === 'section') {
    const level =
      source.level === 'deepest'
        ? 'deepest'
        : positiveInteger(source.level, context, `${path}.level`);
    return {
      ...source,
      kind: 'section',
      level,
      maxMinutes: nullableNumber(source.maxMinutes, context, `${path}.maxMinutes`),
    };
  }
  if (source.kind === 'duration')
    return {
      ...source,
      kind: 'duration',
      targetMinutes: finiteNumber(source.targetMinutes, context, `${path}.targetMinutes`),
      crossSections: boolean(source.crossSections, context, `${path}.crossSections`),
    };
  if (source.kind === 'daily')
    return {
      ...source,
      kind: 'daily',
      minutesPerDay: finiteNumber(source.minutesPerDay, context, `${path}.minutesPerDay`),
      crossSections:
        source.crossSections === undefined
          ? true
          : boolean(source.crossSections, context, `${path}.crossSections`),
    };
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path}.kind 无效`);
}

function decodePart(value: unknown, context: RecordDecodeContext, path: string): ExportPart {
  const source = object(value, context, path);
  return {
    ...source,
    index: nonnegativeInteger(source.index, context, `${path}.index`),
    title: string(source.title, context, `${path}.title`),
    sectionPath: stringArray(source.sectionPath, context, `${path}.sectionPath`),
    ...(source.sectionPaths === undefined
      ? {}
      : {
          sectionPaths: rows(
            source.sectionPaths,
            context,
            `${path}.sectionPaths`,
            (item, ctx, rowPath) => stringArray(item, ctx, rowPath),
          ),
        }),
    entryIds: stringArray(source.entryIds, context, `${path}.entryIds`),
    mode: oneOf(source.mode, ['cloze', 'sentence'] as const, context, `${path}.mode`),
    sentenceCount: nonnegativeInteger(source.sentenceCount, context, `${path}.sentenceCount`),
    translatedCount: nonnegativeInteger(source.translatedCount, context, `${path}.translatedCount`),
    blankCount: nonnegativeInteger(source.blankCount, context, `${path}.blankCount`),
    sourceDurationMs: nonnegativeInteger(
      source.sourceDurationMs,
      context,
      `${path}.sourceDurationMs`,
    ),
    audioDurationMs: nonnegativeInteger(source.audioDurationMs, context, `${path}.audioDurationMs`),
    audioFileName: nonemptyString(source.audioFileName, context, `${path}.audioFileName`),
    sentences: rows(source.sentences, context, `${path}.sentences`, decodeSentence),
  };
}

function decodeSentence(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ExportSentence {
  const source = object(value, context, path);
  return {
    ...source,
    segment: decodeSegment(source.segment, context, `${path}.segment`),
    mediaId: nonemptyString(source.mediaId, context, `${path}.mediaId`),
    entryId: nonemptyString(source.entryId, context, `${path}.entryId`),
    unitTitle: string(source.unitTitle, context, `${path}.unitTitle`),
    ...(source.sectionPath === undefined
      ? {}
      : { sectionPath: stringArray(source.sectionPath, context, `${path}.sectionPath`) }),
    translation: nullableString(source.translation, context, `${path}.translation`),
    blanks: rows(source.blanks, context, `${path}.blanks`, decodeBlank),
    mode: oneOf(source.mode, ['cloze', 'sentence'] as const, context, `${path}.mode`),
  };
}

function decodeSegment(value: unknown, context: RecordDecodeContext, path: string): Segment {
  const source = object(value, context, path);
  const result: Segment = {
    ...source,
    id: nonemptyString(source.id, context, `${path}.id`),
    revisionId: nonemptyString(source.revisionId, context, `${path}.revisionId`),
    ordinal: nonnegativeInteger(source.ordinal, context, `${path}.ordinal`),
    text: string(source.text, context, `${path}.text`),
    textStartOffset: nonnegativeInteger(source.textStartOffset, context, `${path}.textStartOffset`),
    textEndOffset: nonnegativeInteger(source.textEndOffset, context, `${path}.textEndOffset`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
    alignmentStatus: oneOf(
      source.alignmentStatus,
      ['aligned', 'manual', 'needs_review', 'unmatched'] as const,
      context,
      `${path}.alignmentStatus`,
    ),
    excludedFromExercises: boolean(
      source.excludedFromExercises,
      context,
      `${path}.excludedFromExercises`,
    ),
    createdAt: timestamp(source.createdAt, context, `${path}.createdAt`),
  };
  for (const key of ['playbackStartMs', 'playbackEndMs'] as const) {
    if (source[key] !== undefined)
      result[key] = nullableNumber(source[key], context, `${path}.${key}`);
  }
  if (source.timingCleared !== undefined)
    result.timingCleared = boolean(source.timingCleared, context, `${path}.timingCleared`);
  if (source.metadata !== undefined)
    result.metadata = decodeMetadata(source.metadata, context, `${path}.metadata`);
  if (source.alignmentReview !== undefined)
    result.alignmentReview = decodeAlignmentReview(
      source.alignmentReview,
      context,
      `${path}.alignmentReview`,
    );
  return result;
}

function decodeBlank(value: unknown, context: RecordDecodeContext, path: string): Blank {
  const source = object(value, context, path);
  return {
    ...source,
    id: nonemptyString(source.id, context, `${path}.id`),
    exerciseVersionId: nonemptyString(
      source.exerciseVersionId,
      context,
      `${path}.exerciseVersionId`,
    ),
    segmentId: nonemptyString(source.segmentId, context, `${path}.segmentId`),
    startOffset: nonnegativeInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nonnegativeInteger(source.endOffset, context, `${path}.endOffset`),
    answer: string(source.answer, context, `${path}.answer`),
    acceptedAnswers: stringArray(source.acceptedAnswers, context, `${path}.acceptedAnswers`),
    targetLemma: nullableString(source.targetLemma, context, `${path}.targetLemma`),
    partOfSpeechHint: oneOf(
      source.partOfSpeechHint,
      ['noun', 'verb', 'adjective', 'adverb', 'other', 'unknown'] as const,
      context,
      `${path}.partOfSpeechHint`,
    ),
    metadataSource:
      source.metadataSource === null
        ? null
        : oneOf(
            source.metadataSource,
            ['user', 'source', 'rule', 'model'] as const,
            context,
            `${path}.metadataSource`,
          ),
  };
}

function decodeMetadata(value: unknown, context: RecordDecodeContext, path: string) {
  const source = object(value, context, path);
  return {
    ...source,
    key: string(source.key, context, `${path}.key`),
    value: string(source.value, context, `${path}.value`),
    ruleId: nonemptyString(source.ruleId, context, `${path}.ruleId`),
    ruleVersion: positiveInteger(source.ruleVersion, context, `${path}.ruleVersion`),
  };
}

function decodeAlignmentReview(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): AlignmentReview {
  const source = object(value, context, path);
  const result: AlignmentReview = {
    ...source,
    engine: nonemptyString(source.engine, context, `${path}.engine`),
    confidence: nullableNumber(source.confidence, context, `${path}.confidence`),
    needsListeningReview: boolean(
      source.needsListeningReview,
      context,
      `${path}.needsListeningReview`,
    ),
    reasons: stringArray(source.reasons, context, `${path}.reasons`),
  };
  if (source.modelSha256 !== undefined)
    result.modelSha256 = nonemptyString(source.modelSha256, context, `${path}.modelSha256`);
  return result;
}

function positiveInteger(value: unknown, context: RecordDecodeContext, path: string): number {
  const result = nonnegativeInteger(value, context, path);
  if (result > 0) return result;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须为正整数`);
}
