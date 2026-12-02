/** Apply the current application's spacing repair to saved OCR audit rows, without rerunning OCR. */
import { readFile, writeFile } from 'node:fs/promises';
import { repairOcrSpacing } from '@listening/materials';

const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw new Error('Usage: tsx scripts/score-subtitle-ocr-spacing.ts INPUT.json OUTPUT.json');
const report = JSON.parse(await readFile(input, 'utf8')) as {
  rows: Array<{ profile: string; hypothesis: string; seconds: number; [key: string]: unknown }>;
};
repairOcrSpacing('Initialize the local dictionary.');
const repaired = report.rows.map((row) => {
  const started = performance.now();
  const result = repairOcrSpacing(row.hypothesis);
  return {
    ...row,
    profile: row.profile + '+spacing',
    hypothesis: result.text,
    seconds: row.seconds + (performance.now() - started) / 1000,
    spacingRepairCount: result.repairedCount,
  };
});
await writeFile(output, JSON.stringify([...report.rows, ...repaired], null, 2) + '\n');
