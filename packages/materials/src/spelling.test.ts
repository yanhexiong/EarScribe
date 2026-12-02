import { describe, it, expect } from 'vitest';
import { checkTranscriptSpelling, repairOcrSpacing } from './spelling.js';

describe('transcript spelling evidence', () => {
  it('restores the reported sentence, including a contraction and more than three joined words', () => {
    const original = "But,nowthatthat'snolongerprofitable,";
    expect(repairOcrSpacing(original)).toEqual({
      text: "But, now that that's no longer profitable,",
      originalText: original,
      repairedCount: 1,
    });
    expect(checkTranscriptSpelling(original).issues[0]?.suggestions[0]).toBe(
      "now that that's no longer profitable",
    );
  });
  it('inserts only spaces, preserves curly apostrophes and is idempotent', () => {
    const original = '中文 😀 Nowthatit’snolongerprofitable,wehavetomoveon.';
    const repaired = repairOcrSpacing(original);
    expect(repaired.text).toBe('中文 😀 Now that it’s no longer profitable, we have to move on.');
    expect(repaired.text.replaceAll(' ', '')).toBe(original.replaceAll(' ', ''));
    expect(repairOcrSpacing(repaired.text)).toMatchObject({
      text: repaired.text,
      repairedCount: 0,
    });
  });
  it('does not change valid words, identifiers or spelling errors into guessed corrections', () => {
    const original = "We're gonna use a notebook with AMD64 BC-250 NVME and storagge.";
    expect(repairOcrSpacing(original)).toMatchObject({ text: original, repairedCount: 0 });
  });
  it('suggests word boundaries and ordinary spelling repairs without changing the input', () => {
    const text = 'Weneedmore storage. There is alot of storagge.';
    const report = checkTranscriptSpelling(text);
    expect(report.issues.find((i) => i.original === 'Weneedmore')).toMatchObject({
      kind: 'joined_words',
      suggestions: expect.arrayContaining(['We need more']),
    });
    expect(report.issues.find((i) => i.original === 'alot')?.suggestions).toContain('a lot');
    expect(report.issues.find((i) => i.original === 'storagge')?.suggestions).toContain('storage');
    for (const issue of report.issues)
      expect(text.slice(issue.startOffset, issue.endOffset)).toBe(issue.original);
    expect(text).toBe('Weneedmore storage. There is alot of storagge.');
  });
  it('keeps valid words, contractions, spoken forms, Chinese and model identifiers intact', () => {
    const report = checkTranscriptSpelling(
      "We're gonna need storage. I don’t wanna go. 中文 BC250 AMD64",
    );
    expect(report.issues).toEqual([]);
    expect(checkTranscriptSpelling('allot together').issues).toEqual([]);
  });
  it('keeps separate UTF-16 offsets for repeated mistakes and reports unknown names without inventing corrections', () => {
    const text = '中文 😀 storagge, storagge Zzxqvzz.';
    const report = checkTranscriptSpelling(text);
    expect(report.issues.filter((i) => i.original === 'storagge')).toHaveLength(2);
    for (const issue of report.issues)
      expect(text.slice(issue.startOffset, issue.endOffset)).toBe(issue.original);
    expect(report.issues.find((i) => i.original === 'Zzxqvzz')).toMatchObject({
      kind: 'possible_spelling',
    });
  });
});

it('leaves short uncertain OCR tokens intact instead of inventing splits', () => {
  expect(repairOcrSpacing('Archbased.')).toMatchObject({ text: 'Archbased.', repairedCount: 0 });
  expect(repairOcrSpacing("But,nowthatthat'snolongerprofitable,").text).toBe(
    "But, now that that's no longer profitable,",
  );
});
