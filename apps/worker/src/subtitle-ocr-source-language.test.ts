import { mergeSubtitleFrames } from '@listening/materials';
import { normalizeEnglishRevisionInput } from '@listening/domain';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { expect, it } from 'vitest';
import { subtitleCueTranslationInput } from './subtitle-ocr-text-stage.js';

it('removes a short Chinese line merged into an English OCR line before creating segments', () => {
  const frame: SubtitleOcrPreviewFrame = {
    atMs: 500,
    cropUrl: null,
    lines: [
      {
        text: "without scrolling past the author's life story first.对。",
        language: 'en',
        confidence: 0.94,
        kept: true,
      },
    ],
  };
  const cue = mergeSubtitleFrames([frame], 500, 1000)[0]!;
  const translation = subtitleCueTranslationInput('en', cue);
  const input = normalizeEnglishRevisionInput('en', {
    correctedText: cue.text,
    segments: [
      {
        text: cue.text,
        textStartOffset: 0,
        textEndOffset: cue.text.length,
        timeStartMs: cue.startMs,
        timeEndMs: cue.endMs,
        ...translation,
        alignmentStatus: 'needs_review',
      },
    ],
  });

  expect(input.correctedText).toBe("without scrolling past the author's life story first.");
  expect(input.segments[0]).toMatchObject({
    text: "without scrolling past the author's life story first.",
    translation: '对。',
  });
  expect(input.evidence[0]).toMatchObject({ action: 'moved_to_translation', fragment: '对。' });
});

it('moves a recognized second-row Chinese OCR cue to the overlapping English cue', () => {
  const frame: SubtitleOcrPreviewFrame = {
    atMs: 500,
    cropUrl: null,
    lines: [
      { text: 'Yeah.', language: 'en', confidence: 0.97, kept: true },
      { text: '对。', language: 'zh', confidence: 0.93, kept: false },
    ],
  };
  const cue = mergeSubtitleFrames([frame], 500, 1000)[0]!;
  const translation = subtitleCueTranslationInput('en', cue);
  const input = normalizeEnglishRevisionInput('en', {
    correctedText: cue.text,
    segments: [
      {
        text: cue.text,
        textStartOffset: 0,
        textEndOffset: cue.text.length,
        timeStartMs: cue.startMs,
        timeEndMs: cue.endMs,
        ...translation,
        alignmentStatus: 'needs_review',
      },
    ],
  });
  expect(cue.translation).toBe('对。');
  expect(input.correctedText).toBe('Yeah.');
  expect(input.segments[0]).toMatchObject({ text: 'Yeah.', translation: '对。' });
  expect(input.segments[0]?.translationSource).toBe('subtitle');
  expect(input.evidence[0]).toMatchObject({
    action: 'moved_to_translation',
    fragment: '对。',
    sourceOrdinal: 0,
  });
  expect(subtitleCueTranslationInput('zh', cue)).toEqual({});
});
