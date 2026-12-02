/** Replay frozen local OCR lines, preserving every excluded or suspicious line in evidence. */
import { readFile, writeFile } from 'node:fs/promises';
import { classifyOcrLines } from '../packages/runtime/src/subtitle-ocr.js';
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('FRAMES_JSON OUTPUT');
const frames = JSON.parse(await readFile(input, 'utf8'));
const rows = frames.map((f: any) => ({
  atMs: f.atMs,
  lines: classifyOcrLines(f.lines, 'english', true),
}));
const chinese = rows.flatMap((f: any) =>
  f.lines.filter((l: any) => l.language === 'zh').map((l: any) => ({ atMs: f.atMs, ...l })),
);
await writeFile(
  output,
  JSON.stringify(
    {
      frames: rows,
      counts: {
        frames: rows.length,
        chineseLines: chinese.length,
        excluded: chinese.filter((l: any) => l.translationEvidence?.useAsTranslation === false)
          .length,
        needsReview: chinese.filter((l: any) => l.translationEvidence?.needsReview).length,
      },
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    chinese: chinese.length,
    excluded: chinese
      .filter((l: any) => l.translationEvidence?.useAsTranslation === false)
      .map((l: any) => [l.atMs, l.text]),
    review: chinese
      .filter((l: any) => l.translationEvidence?.needsReview)
      .map((l: any) => [l.atMs, l.text]),
  }),
);
