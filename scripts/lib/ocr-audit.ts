export interface OcrAuditRow {
  second: number;
  reference: string;
  hypothesis: string;
  seconds: number;
}
export const ocrWords = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('’', "'")
    .match(/[a-z0-9]+(?:'[a-z0-9]+)*/g) ?? [];
function distance(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row.push(
        Math.min(
          previous[j]! + 1,
          row[j - 1]! + 1,
          previous[j - 1]! + Number(a[i - 1] !== b[j - 1]),
        ),
      );
    previous = row;
  }
  return previous[b.length]!;
}
export function scoreOcrRows(rows: OcrAuditRow[]) {
  const captions = rows.filter((r) => ocrWords(r.reference).length),
    blanks = rows.filter((r) => !ocrWords(r.reference).length);
  const referenceWords = captions.reduce((s, r) => s + ocrWords(r.reference).length, 0);
  const wordErrors = captions.reduce(
    (s, r) => s + distance(ocrWords(r.reference), ocrWords(r.hypothesis)),
    0,
  );
  return {
    captionFrames: captions.length,
    exactCaptionFrames: captions.filter(
      (r) => ocrWords(r.reference).join(' ') === ocrWords(r.hypothesis).join(' '),
    ).length,
    referenceWords,
    wordErrors,
    wer: referenceWords ? wordErrors / referenceWords : null,
    emptyFrames: blanks.length,
    falsePositiveEmptyFrames: blanks.filter((r) => ocrWords(r.hypothesis).length).length,
    meanSeconds: rows.reduce((s, r) => s + r.seconds, 0) / rows.length,
  };
}
