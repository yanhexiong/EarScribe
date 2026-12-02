/** Compare an explicitly supplied historical implementation with production, on local OCR evidence. */
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { deduplicateSubtitleCues } from '@listening/materials';
const [input, translations, legacy, output] = process.argv.slice(2);
if (!input || !translations || !legacy || !output)
  throw new Error('CUES TRANSLATIONS LEGACY_MODULE OUTPUT');
const doc = JSON.parse(await readFile(input, 'utf8'));
const rows = JSON.parse(await readFile(translations, 'utf8'));
const cues = doc.inputCues.map((c: any, i: number) => ({
  ...c,
  translation: rows.find((r: any) => r.cue === i)?.translation ?? '',
}));
const previous = await import(pathToFileURL(resolve(legacy)).href);
const before = previous.deduplicateSubtitleCues(cues);
const after = deduplicateSubtitleCues(cues);
const changed = after.cues.flatMap((c: any) => {
  const old = before.cues.find((p: any) => p.startMs === c.startMs && p.endMs === c.endMs);
  return old && old.translation !== c.translation
    ? [
        {
          startMs: c.startMs,
          endMs: c.endMs,
          text: c.text,
          before: old.translation,
          after: c.translation,
        },
      ]
    : [];
});
await writeFile(
  output,
  JSON.stringify(
    {
      sampledOriginalCues: rows.length,
      nonemptyTranslations: rows.filter((r: any) => r.translation).length,
      changed,
      beforeMerges: before.changes.length,
      afterMerges: after.changes.length,
      translationMerges: after.changes.filter((c) => c.translationsBefore.some(Boolean)),
    },
    null,
    2,
  ),
);
console.log(JSON.stringify({ sampled: rows.length, changed: changed.length }));
