import { describe, expect, it } from 'vitest';
import {
  acquiredTranslationSummary,
  readAcquiredTranslation,
  readTranslationImportOutput,
  translationImportSummary,
  translationOriginLabel,
  translationOriginTag,
} from './translation-origin';

describe('translation origin', () => {
  it('names each origin and falls back to the source for older rows', () => {
    expect(
      translationOriginLabel({
        source: 'subtitle',
        origin: { kind: 'subtitle_file', fileName: 'a.zh.srt' },
      }),
    ).toBe('字幕文件 a.zh.srt');
    expect(
      translationOriginLabel({
        source: 'subtitle',
        origin: { kind: 'caption_track', trackLanguage: 'zh-Hans' },
      }),
    ).toBe('平台中文字幕（zh-Hans）');
    expect(translationOriginTag({ source: 'subtitle', origin: { kind: 'ocr' } })).toBe('画面字幕');
    expect(translationOriginLabel({ source: 'model' })).toBe('AI 翻译');
    expect(translationOriginTag({ source: 'model' })).toBe('AI');
    expect(translationOriginLabel({ source: 'user' })).toBe('手动');
    expect(translationOriginLabel(undefined)).toBeNull();
  });

  it('reads the task output defensively and summarizes what happened', () => {
    expect(readTranslationImportOutput({ revisionId: 'r', filledCount: -1 })).toBeNull();
    const output = readTranslationImportOutput({
      revisionId: 'r',
      filledCount: 3,
      replacedCount: 0,
      keptCount: 2,
      conflictCount: 1,
      noCueCount: 4,
      unmatchedCues: [{ text: '片尾', timeStartMs: 9000, timeEndMs: 9500 }, { bad: true }],
    })!;
    expect(output.unmatchedCues).toHaveLength(1);
    expect(translationImportSummary(output)).toEqual([
      '填入 3 句原本没有译文的句子',
      '2 句按覆盖范围保留了原译文',
      '1 句在导入期间被改过，没有覆盖',
      '4 句没有对上字幕，仍是原样',
      '1 条字幕没对上任何句子（见下方列表）',
    ]);
  });
});

describe('translation of an acquired transcript', () => {
  const imported = {
    translationFilledCount: 3,
    translationReplacedCount: 0,
    translationKeptCount: 0,
    translationConflictCount: 0,
    translationNoCueCount: 1,
    translationUnmatchedCueCount: 1,
  };

  it('reports carried and imported translations from scalar summary fields', () => {
    const acquired = readAcquiredTranslation({
      translationCarriedCount: 4,
      translationDroppedCount: 1,
      ...imported,
    });
    expect(acquiredTranslationSummary(acquired!)).toEqual([
      '从上一版带过来 4 句译文',
      '1 条旧译文没能放进新句子（上一版里仍在）',
      '另导入的译文：填入 3 句原本没有译文的句子',
      '另导入的译文：1 句没有对上字幕，仍是原样',
      '1 条字幕没对上任何句子，可在校对页重新「导入译文」查看',
    ]);
  });

  it('keeps a failed import to its error and carryover, never to zero result counts', () => {
    const acquired = readAcquiredTranslation({
      ...imported,
      translationFilledCount: 0,
      translationCarriedCount: 2,
      translationDroppedCount: 1,
      translationImportError: '平台字幕下载失败',
    });
    expect(acquired).toEqual({
      imported: null,
      carryover: { carriedCount: 2, droppedCount: 1 },
      error: '平台字幕下载失败',
    });
    expect(acquiredTranslationSummary(acquired!)).toEqual([
      '从上一版带过来 2 句译文',
      '1 条旧译文没能放进新句子（上一版里仍在）',
    ]);
  });

  it.each([-1, '3', {}, null, 0.5])('ignores invalid counts (%j)', (translationFilledCount) => {
    expect(readAcquiredTranslation({ ...imported, translationFilledCount })).toBeNull();
  });

  it('does not inspect nested details from older tasks or invent absent results', () => {
    expect(readAcquiredTranslation({ revisionId: 'r2', segmentCount: 3 })).toBeNull();
    expect(
      readAcquiredTranslation({
        translationCarryover: { carriedCount: 4, droppedCount: 1 },
        translationImport: { revisionId: 'r2', filledCount: 3 },
      }),
    ).toBeNull();
    expect(readAcquiredTranslation(null)).toBeNull();
    expect(
      acquiredTranslationSummary(
        readAcquiredTranslation({
          translationCarriedCount: 0,
          translationDroppedCount: 0,
        })!,
      ),
    ).toEqual([]);
  });
});
