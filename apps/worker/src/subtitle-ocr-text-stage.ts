import type {
  MaterialProcessingOptions,
  NewSegmentInput,
  Segment,
  SubtitleOcrTaskInput,
  TranscriptSpellingCheck,
} from '@listening/contracts';
import { hasChinese } from '@listening/contracts';
import {
  checkTranscriptSpelling,
  repairOcrSpacing,
  segmentSubtitleCues,
  type SubtitleCue,
} from '@listening/materials';
import { isEnglishSourceLanguage } from '@listening/domain';
import {
  readTextProcessingConfig,
  resolveMaterialProcessingOptions,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import type { AuthoringProgress } from './job-context.js';

export interface PrepareSubtitleOcrTextInput {
  runtime: Runtime;
  engine: SubtitleOcrEngine;
  taskInput: SubtitleOcrTaskInput;
  baseSegments: Segment[] | undefined;
  originalCues: SubtitleCue[];
  cues: SubtitleCue[];
  recognitionWarnings: Set<string>;
  progress: AuthoringProgress;
}

export interface PreparedSubtitleOcrText {
  rawText: string;
  cues: SubtitleCue[];
  spacingRepairCount: number;
  options: MaterialProcessingOptions;
  sentences: SubtitleCue[];
  warnings: string[];
  segments: NewSegmentInput[];
  text: string;
  spellingCheck: TranscriptSpellingCheck;
}

export function prepareSubtitleOcrText(
  input: PrepareSubtitleOcrTextInput,
): PreparedSubtitleOcrText {
  const rawText = input.originalCues.map((cue) => cue.text).join('\n\n');
  let spacingRepairCount = 0;
  const cues = input.cues.map((cue) => {
    const repaired =
      input.engine.restoreSpacing === false
        ? { text: cue.text, repairedCount: 0 }
        : repairOcrSpacing(cue.text);
    spacingRepairCount += repaired.repairedCount;
    return { ...cue, text: repaired.text };
  });
  if (!cues.length) throw new Error('所选区域没有识别到保留语言的字幕，请先试识别并调整区域');
  const options = resolveMaterialProcessingOptions(
    input.runtime,
    input.taskInput.baseRevisionId ?? undefined,
    undefined,
    readTextProcessingConfig(input.runtime),
  );
  const sentences = segmentSubtitleCues(cues, input.taskInput.segmentation, options);
  const warnings: string[] = [...input.recognitionWarnings];
  if (spacingRepairCount)
    warnings.push(
      `已为 ${spacingRepairCount} 处粘连文字恢复词间空格；原始 OCR 文本已保留，请在校对时确认。`,
    );
  const materialLanguage = input.runtime.app.getMaterialDetail(input.taskInput.materialId).material
    .language;
  let offset = 0;
  const segments: NewSegmentInput[] = sentences.map((sentence) => {
    const textStartOffset = offset;
    offset += sentence.text.length + 2;
    const old = input.baseSegments?.find((segment) => segment.text === sentence.text);
    return {
      text: sentence.text,
      textStartOffset,
      textEndOffset: textStartOffset + sentence.text.length,
      timeStartMs: sentence.startMs,
      timeEndMs: sentence.endMs,
      ...subtitleCueTranslationInput(materialLanguage, sentence),
      // OCR confidence measures text recognition, not audio boundary accuracy or human review.
      alignmentStatus: 'needs_review',
      excludedFromExercises: old?.excludedFromExercises,
      metadata: old?.metadata,
    };
  });
  const text = sentences.map((sentence) => sentence.text).join('\n\n');
  input.progress('spelling', '检查英文拼写与单词粘连');
  const spellingCheck = checkTranscriptSpelling(text);
  if (spellingCheck.issues.length)
    warnings.push(
      `发现 ${spellingCheck.issues.length} 处疑似拼写或单词粘连，请校对原文；未自动改写识别文字。`,
    );
  return {
    rawText,
    cues,
    spacingRepairCount,
    options,
    sentences,
    warnings,
    segments,
    text,
    spellingCheck,
  };
}

/** Carry a separate Chinese OCR row into revision creation as a subtitle translation candidate. */
export function subtitleCueTranslationInput(
  language: string,
  sentence: SubtitleCue,
): Pick<NewSegmentInput, 'translation' | 'translationSource' | 'translationNeedsReview'> {
  if (
    !isEnglishSourceLanguage(language) ||
    !sentence.translation.trim() ||
    !hasChinese(sentence.translation)
  )
    return {};
  return {
    translation: sentence.translation,
    translationSource: 'subtitle',
    translationNeedsReview: true,
  };
}
