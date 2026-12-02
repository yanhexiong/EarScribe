import { describe, expect, it } from 'vitest';
import {
  boundaryPaddingInput,
  evidenceTotal,
  formatEvidenceRange,
  formatEvidenceTime,
  maxEvidenceItems,
  parseOcrEvidence,
  parsePaddingMs,
  shortModelSha,
} from './ocr-evidence';

describe('formatEvidenceTime', () => {
  it.each([
    [0, '00:00.0'],
    [5_300, '00:05.3'],
    [59_999, '00:59.9'],
    [65_040, '01:05.0'],
    [3_725_500, '62:05.5'],
    [-5, '00:00.0'],
  ])('formats %i ms as %s', (ms, expected) => {
    expect(formatEvidenceTime(ms)).toBe(expected);
  });

  it('shows a range only when the end is later', () => {
    expect(formatEvidenceRange(1_000, 2_500)).toBe('00:01.0–00:02.5');
    expect(formatEvidenceRange(1_000, 1_000)).toBe('00:01.0');
    expect(formatEvidenceRange(1_000, null)).toBe('00:01.0');
  });
});

describe('parseOcrEvidence', () => {
  it('returns nothing for missing, empty or foreign checkpoints', () => {
    expect(parseOcrEvidence(undefined)).toEqual([]);
    expect(parseOcrEvidence('x')).toEqual([]);
    expect(parseOcrEvidence([])).toEqual([]);
    expect(parseOcrEvidence({ ocrRetries: [{}] })).toEqual([]);
    expect(
      parseOcrEvidence({
        ocrCleanup: { version: 'local-cleanup-v1', removed: [], repairs: [], mergedVariants: 0 },
        subtitleDeduplication: { version: 'temporal-v3', changes: [] },
        subtitleWordVotes: { version: 'word-v1', changes: [] },
      }),
    ).toEqual([]);
  });

  it('groups cleanup removals by reason and lists repairs and merged variants', () => {
    const [section] = parseOcrEvidence({
      ocrCleanup: {
        version: 'local-cleanup-v1',
        dominantHeight: 40,
        removed: [
          { atMs: 12_340, text: 'www.example.com', reason: 'url_overlay' },
          { atMs: 2_000, text: 'tiny  text', reason: 'small_background_text' },
          { atMs: 1_000, text: 'more tiny', reason: 'small_background_text' },
          { atMs: 3_000, text: 'odd', reason: 'brand_new_reason' },
          { atMs: 'x', text: 'bad time', reason: 'url_overlay' },
          { atMs: 4_000, text: '', reason: 'url_overlay' },
          null,
        ],
        repairs: [
          { atMs: 5_000, original: 'I t', replacement: 'It', reason: 'short_ocr_dropout' },
          { atMs: 6_000, original: 'only original' },
        ],
        mergedVariants: 63,
      },
    });
    expect(section!.id).toBe('cleanup');
    expect(section!.groups.map((group) => [group.label, group.count])).toEqual([
      ['小号背景文字', 2],
      ['网址/水印', 1],
      ['brand_new_reason', 1],
      ['短时识别修复', 1],
      ['归并的重复识别', 63],
    ]);
    // Sorted by time, whitespace collapsed.
    expect(section!.groups[0]!.items).toEqual([
      { time: '00:01.0', text: 'more tiny' },
      { time: '00:02.0', text: 'tiny text' },
    ]);
    expect(section!.groups[3]!.items).toEqual([{ time: '00:05.0', text: 'I t → It' }]);
    expect(section!.groups[4]!.items).toEqual([]);
  });

  it('explains text removed from outside the bilingual caption band', () => {
    const [section] = parseOcrEvidence({
      ocrCleanup: {
        version: 'local-cleanup-v1',
        removed: [{ atMs: 4_200, text: 'HomeKit', reason: 'outside_bilingual_caption_band' }],
      },
    });

    expect(section!.groups).toEqual([
      {
        key: 'outside_bilingual_caption_band',
        label: '字幕双语区域之外的背景文字',
        count: 1,
        items: [{ time: '00:04.2', text: 'HomeKit' }],
        more: 0,
      },
    ]);
  });

  it('caps listed items and reports how many were left out', () => {
    const removed = Array.from({ length: 27 }, (_, index) => ({
      atMs: index * 1_000,
      text: 'bg ' + index,
      reason: 'small_background_text',
    }));
    const [section] = parseOcrEvidence({ ocrCleanup: { version: 'local-cleanup-v1', removed } });
    const [first] = section!.groups;
    expect(first!.count).toBe(27);
    expect(first!.items).toHaveLength(maxEvidenceItems);
    expect(first!.more).toBe(7);
    expect(
      parseOcrEvidence({ ocrCleanup: { version: 'local-cleanup-v1', removed } }, 5)[0]!.groups[0]!
        .more,
    ).toBe(22);
  });

  it('counts deduplication by reason and accepts string or array before text', () => {
    const sections = parseOcrEvidence({
      subtitleDeduplication: {
        version: 'temporal-v3',
        changes: [
          {
            reason: 'near_text',
            startMs: 1_000,
            endMs: 3_000,
            before: ['a cat', 'a cats'],
            after: 'a cats',
          },
          { reason: 'same_text', startMs: 500, endMs: 900, before: 'hi', after: 'hi' },
          { reason: 'transient_fragment', startMs: 9_000, endMs: 9_400, before: ['x'], after: 'y' },
          { reason: 'future_reason', startMs: 10_000, before: 'a', after: 'b' },
          { reason: 'same_text', startMs: 1, endMs: 2, before: 42, after: 'bad before' },
          { reason: 'same_text', startMs: 'x', endMs: 2, before: 'a', after: 'b' },
          { reason: 'same_text', startMs: 1, endMs: 2, before: [], after: 'b' },
        ],
      },
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]!.groups.map((group) => [group.label, group.count])).toEqual([
      ['相同文字', 1],
      ['相似识别', 1],
      ['短暂识别残片', 1],
      ['future_reason', 1],
    ]);
    expect(sections[0]!.groups[1]!.items).toEqual([
      { time: '00:01.0–00:03.0', text: 'a cat ｜ a cats → a cats' },
    ]);
    expect(sections[0]!.groups[3]!.items[0]).toEqual({ time: '00:10.0', text: 'a → b' });
  });

  it('lists word vote changes and totals every group', () => {
    const sections = parseOcrEvidence({
      subtitleWordVotes: {
        version: 'word-v1',
        changes: [
          {
            startMs: 405_000,
            endMs: 408_000,
            before: "itbut'some",
            after: 'some',
            changedWords: 1,
            observations: 3,
            evidence: [],
          },
          { startMs: 1, endMs: 2, before: 'a' },
        ],
      },
      subtitleDeduplication: { version: 'temporal-v1', changes: 'nope' },
    });
    expect(sections.map((section) => section.id)).toEqual(['wordVotes']);
    expect(sections[0]!.groups[0]!.items).toEqual([
      { time: '06:45.0–06:48.0', text: "itbut'some → some" },
    ]);
    expect(evidenceTotal(sections)).toBe(1);
  });

  it('ignores sections with an unknown version family', () => {
    expect(
      parseOcrEvidence({
        ocrCleanup: { version: 'other', removed: [{ atMs: 1, text: 'a', reason: 'url_overlay' }] },
        subtitleDeduplication: { changes: [{ startMs: 1, before: 'a', after: 'b' }] },
        subtitleWordVotes: null,
      }),
    ).toEqual([]);
  });

  it('truncates very long texts', () => {
    const [section] = parseOcrEvidence({
      ocrCleanup: {
        version: 'local-cleanup-v1',
        removed: [{ atMs: 0, text: 'x'.repeat(500), reason: 'url_overlay' }],
      },
    });
    expect(section!.groups[0]!.items[0]!.text).toHaveLength(121);
  });
});

describe('shortModelSha', () => {
  it('shortens full hashes and rejects anything else', () => {
    expect(shortModelSha('C9567EFBE9C1' + 'a'.repeat(52))).toBe('c9567efbe9c1');
    expect(shortModelSha('abc')).toBeNull();
    expect(shortModelSha('zzzzzzzzzzzzzzzz')).toBeNull();
    expect(shortModelSha(undefined)).toBeNull();
    expect(shortModelSha(12)).toBeNull();
  });
});

describe('boundary padding input', () => {
  it('parses whole milliseconds between 0 and 500', () => {
    expect(parsePaddingMs('0')).toBe(0);
    expect(parsePaddingMs(' 500 ')).toBe(500);
    expect(parsePaddingMs('501')).toBeNull();
    expect(parsePaddingMs('-1')).toBeNull();
    expect(parsePaddingMs('1.5')).toBeNull();
    expect(parsePaddingMs('')).toBeNull();
    expect(parsePaddingMs('1e2')).toBeNull();
  });

  it('is omitted at the defaults and sent once either value differs', () => {
    expect(boundaryPaddingInput('80', '120')).toBeUndefined();
    expect(boundaryPaddingInput('0', '120')).toEqual({ startMs: 0, endMs: 120 });
    expect(boundaryPaddingInput('80', '200')).toEqual({ startMs: 80, endMs: 200 });
    expect(boundaryPaddingInput('', '120')).toBeNull();
    expect(boundaryPaddingInput('80', '900')).toBeNull();
  });
});
