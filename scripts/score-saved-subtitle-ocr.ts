/** Score saved full-video OCR frames at reference timestamps without another model call. */
import { readFile, writeFile } from 'node:fs/promises';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { repairOcrSpacing } from '@listening/materials';
import { scoreOcrRows, type OcrAuditRow } from './lib/ocr-audit.js';
const [framePath, referencePath, output] = process.argv.slice(2);
if (!framePath || !referencePath || !output)
  throw new Error(
    'Usage: tsx scripts/score-saved-subtitle-ocr.ts FRAMES.json REFERENCES.json OUTPUT.json',
  );
const frames: SubtitleOcrPreviewFrame[] = JSON.parse(await readFile(framePath, 'utf8'));
const references: { second: number; reference: string }[] = JSON.parse(
  await readFile(referencePath, 'utf8'),
);
const rows = references.map((reference) => {
  const frame = frames.find((f) => f.atMs === reference.second * 1000);
  if (!frame) throw new Error(`No saved frame at ${reference.second} seconds`);
  return {
    ...reference,
    seconds: 0,
    hypothesis: frame.lines
      .filter((l) => l.kept)
      .map((l) => l.text)
      .join(' '),
  };
});
const score = (input: OcrAuditRow[]) => {
  const { meanSeconds: _notMeasured, ...metrics } = scoreOcrRows(input);
  return { ...metrics, meanSeconds: null };
};
const report = {
  note: 'Saved local OCR only; no new API or inference calls. Per-frame runtime is unavailable.',
  raw: score(rows),
  spacing: score(rows.map((r) => ({ ...r, hypothesis: repairOcrSpacing(r.hypothesis).text }))),
  rows: rows.map(({ seconds: _notMeasured, ...row }) => row),
};
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ raw: report.raw, spacing: report.spacing }));
