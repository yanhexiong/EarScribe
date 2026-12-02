import { chmod, cp, mkdir, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';

const [sourceArg, targetArg] = process.argv.slice(2);
if (!sourceArg || !targetArg)
  throw new Error(
    'Usage: pnpm exec tsx scripts/clone-single-model-ocr-data.mts SOURCE_DIR TARGET_DIR',
  );

const source = resolve(sourceArg);
const target = resolve(targetArg);
const targetItems = await readdir(target).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
if (targetItems.length) throw new Error(`Refusing to populate non-empty target: ${target}`);

await mkdir(target, { recursive: true, mode: 0o700 });
const sourceDb = join(source, 'listening.sqlite');
const targetDb = join(target, 'listening.sqlite');
const database = new DatabaseSync(sourceDb, { readOnly: true });
try {
  const escapedTarget = targetDb.replaceAll("'", "''");
  database.exec(`VACUUM INTO '${escapedTarget}'`);
} finally {
  database.close();
}
await chmod(targetDb, 0o600);
for (const name of ['media', 'documents'])
  await cp(join(source, name), join(target, name), {
    recursive: true,
    preserveTimestamps: true,
  });
await chmod(target, 0o700);
const secretItems = await readdir(target);
if (secretItems.includes('secrets.json'))
  throw new Error('Secret file was copied into OCR replay data');
console.log(
  JSON.stringify({ target, vacuumInto: true, copied: ['listening.sqlite', 'media', 'documents'] }),
);
