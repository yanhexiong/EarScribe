import type { NewSegmentInput, UpdateSegmentInput } from '@listening/contracts';
import { expect, it } from 'vitest';
import {
  mergeSourceCleanupEvidence,
  normalizeEnglishRevisionInput,
} from '../src/source-language-normalization.js';

function segment(
  text: string,
  timeStartMs: number | null,
  timeEndMs: number | null,
  extra: Partial<NewSegmentInput> = {},
): NewSegmentInput {
  return {
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs,
    timeEndMs,
    alignmentStatus: 'needs_review',
    ...extra,
  };
}

it('moves appended Chinese from an English subtitle cue to its empty translation', () => {
  const input = segment('Yeah.\n对。', 0, 1000);
  const result = normalizeEnglishRevisionInput('en', {
    correctedText: input.text,
    segments: [input],
  });
  expect(result).toMatchObject({
    correctedText: 'Yeah.',
    segments: [
      {
        text: 'Yeah.',
        translation: '对。',
        translationSource: 'subtitle',
        translationNeedsReview: true,
      },
    ],
    evidence: [{ action: 'moved_to_translation', fragment: '对。', sourceOrdinal: 0 }],
  });
  expect(result.segments[0]?.textStartOffset).toBe(0);
  expect(result.segments[0]?.textEndOffset).toBe(5);
  expect(result.segments[0]?.translationSource).toBe('subtitle');
});

it('drops a short OCR Chinese run with review evidence when an explicit translation exists', () => {
  const input = segment("without scrolling past the author's life story first.对。", 500, 1600, {
    translation: '在看到作者生平之前。',
  });
  const result = normalizeEnglishRevisionInput('en-US', {
    correctedText: input.text,
    segments: [input],
  });
  expect(result.correctedText).toBe("without scrolling past the author's life story first.");
  expect(result.segments[0]?.translation).toBe('在看到作者生平之前。');
  expect(result.evidence).toMatchObject([
    {
      action: 'dropped_existing_translation',
      fragment: '对。',
      sourceOrdinal: 0,
      timeStartMs: 500,
      timeEndMs: 1600,
    },
  ]);
});

it('uses inherited translations only when the updated segment omitted a translation field', () => {
  const omitted = segment('Yeah.对。', 0, 1000);
  const inherited = normalizeEnglishRevisionInput(
    'en',
    { correctedText: omitted.text, segments: [omitted] },
    new Map([[0, '已经有的译文。']]),
  );
  expect(inherited.segments[0]).not.toHaveProperty('translation');
  expect(inherited.evidence[0]).toMatchObject({ action: 'dropped_existing_translation' });

  const explicitlyCleared = { ...omitted, translation: '' };
  const cleared = normalizeEnglishRevisionInput(
    'en',
    { correctedText: explicitlyCleared.text, segments: [explicitlyCleared] },
    new Map([[0, 'older translation']]),
  );
  expect(cleared.segments[0]?.translation).toBe('对。');
  expect(cleared.evidence[0]).toMatchObject({ action: 'moved_to_translation' });
});

it('drops an OCR subtitle candidate with evidence when the overlapping sentence has an inherited translation', () => {
  const input = segment('Yeah.', 0, 1000, {
    translation: '对。',
    translationSource: 'subtitle',
    translationNeedsReview: true,
  });
  const result = normalizeEnglishRevisionInput(
    'en',
    { correctedText: input.text, segments: [input] },
    new Map([[0, '已有人工译文。']]),
  );
  expect(result.segments[0]?.translation).toBe('已有人工译文。');
  expect(result.evidence).toMatchObject([
    { action: 'dropped_existing_translation', fragment: '对。', sourceOrdinal: 0 },
  ]);
});

it('keeps the saved translation source when an OCR candidate is dropped', () => {
  const input: UpdateSegmentInput = {
    ...segment('Yeah.', 0, 1000),
    id: 'segment-one',
    translation: '识别到的字幕。',
    translationSource: 'subtitle',
    translationNeedsReview: true,
  };
  const result = normalizeEnglishRevisionInput(
    'en',
    { correctedText: input.text, segments: [input] },
    new Map([[0, { text: '已有人工译文。', source: 'model' }]]),
  );
  expect(result.segments[0]).toMatchObject({
    id: 'segment-one',
    translation: '已有人工译文。',
    translationSource: 'model',
  });
  expect(result.evidence[0]).toMatchObject({
    action: 'dropped_existing_translation',
    fragment: '识别到的字幕。',
  });
});

it('attaches a standalone bilingual subtitle cue to the unique overlapping English cue', () => {
  const english = segment('Yeah.', 0, 1000);
  const chinese = segment('对。', 400, 1200);
  const result = normalizeEnglishRevisionInput('en', {
    correctedText: 'Yeah.\n对。',
    segments: [english, chinese],
  });
  expect(result.correctedText).toBe('Yeah.');
  expect(result.segments).toHaveLength(1);
  expect(result.segments[0]?.translation).toBe('对。');
  expect(result.evidence[0]).toMatchObject({
    action: 'moved_to_translation',
    sourceOrdinal: 1,
    targetOrdinal: 0,
  });
});

it('preserves dropped standalone cue evidence when there is no overlap or the translation exists', () => {
  const translated = segment('That is it.', 0, 1000, { translation: '就是这样。' });
  const chinese = segment('对。', 1200, 1600);
  const result = normalizeEnglishRevisionInput('en', {
    correctedText: 'That is it.\n对。',
    segments: [translated, chinese],
  });
  expect(result.correctedText).toBe('That is it.');
  expect(result.evidence).toMatchObject([
    { action: 'removed_chinese_cue', fragment: '对。', sourceOrdinal: 1 },
  ]);

  const overlappingChinese = segment('对。', 500, 900);
  const overlapResult = normalizeEnglishRevisionInput('en', {
    correctedText: 'That is it.\n对。',
    segments: [translated, overlappingChinese],
  });
  expect(overlapResult.evidence[0]).toMatchObject({
    action: 'dropped_overlapping_translation',
    targetOrdinal: 0,
  });
});

it('preserves update IDs for retained sentences and does not filter Chinese materials', () => {
  const input: UpdateSegmentInput = { ...segment('（笑） Okay , fine.', null, null), id: 'seg-1' };
  const result = normalizeEnglishRevisionInput('en', {
    correctedText: input.text,
    segments: [input],
  });
  expect(result.segments[0]).toMatchObject({ id: 'seg-1', text: 'Okay, fine.' });
  expect(
    normalizeEnglishRevisionInput('zh', {
      correctedText: '只有中文。',
      segments: [segment('只有中文。', null, null)],
    }).correctedText,
  ).toBe('只有中文。');
});

it('deduplicates generated cleanup evidence across repeated autosaves', () => {
  const input = segment('Yeah.对。', 0, 1000);
  const evidence = normalizeEnglishRevisionInput('en', {
    correctedText: input.text,
    segments: [{ ...input, id: 'seg-1' }],
  }).evidence;
  expect(mergeSourceCleanupEvidence(evidence, evidence)).toEqual(evidence);
  expect(mergeSourceCleanupEvidence(undefined, [])).toBeUndefined();
});
