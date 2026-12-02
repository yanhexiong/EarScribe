/** Real pinned local models on the same 14 production crops; no provider configuration. */
import { readFile, writeFile } from 'node:fs/promises';
import { RapidOcrEngine, classifyOcrLines } from '@listening/runtime';
import { repairOcrSpacing } from '@listening/materials';
import { scoreOcrRows, type OcrAuditRow } from './lib/ocr-audit.js';
const [manifest, output] = process.argv.slice(2);
if (!manifest || !output)
  throw new Error('Usage: tsx scripts/audit-subtitle-ocr-local.ts SAMPLES.json OUTPUT.json');
const samples = JSON.parse(await readFile(manifest, 'utf8'));
const rows: Array<OcrAuditRow & { profile: string; lines: unknown; repairedCount?: number }> = [];
for (const [profile, crop, bilingual] of [
  ['english-en5', 'english', false],
  ['bilingual-en5-ch4', 'complete', true],
] as const) {
  const engine = new RapidOcrEngine({ bilingual });
  try {
    for (const sample of samples) {
      const start = performance.now();
      const lines = classifyOcrLines(await engine.recognize(sample[crop]), 'english');
      const seconds = (performance.now() - start) / 1000;
      const hypothesis = lines
        .filter((l) => l.kept)
        .map((l) => l.text)
        .join(' ');
      const row = {
        profile,
        second: sample.second,
        reference: sample.reference,
        hypothesis,
        seconds,
        lines,
      };
      rows.push(row);
      const repaired = repairOcrSpacing(hypothesis);
      rows.push({
        ...row,
        profile: profile + '+spacing',
        hypothesis: repaired.text,
        repairedCount: repaired.repairedCount,
      });
    }
  } finally {
    engine.close();
  }
}
const report = {
  timing: 'Includes first-frame Python/model cold initialization; persistent engine thereafter',
  summaries: Object.fromEntries(
    [...new Set(rows.map((r) => r.profile))].map((name) => [
      name,
      scoreOcrRows(rows.filter((r) => r.profile === name)),
    ]),
  ),
  rows,
};
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summaries, null, 2));
