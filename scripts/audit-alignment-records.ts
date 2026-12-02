import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { planAlignmentRepairs } from '@listening/runtime';

const args = process.argv.slice(2).filter((argument) => argument !== '--');
if (args.length !== 1 || args[0]!.startsWith('-')) {
  throw new Error(
    '用法：pnpm exec tsx scripts/audit-alignment-records.ts <数据库文件>；只读检查，不执行修复。',
  );
}

const database = resolve(args[0]!);
const db = new DatabaseSync(database, { readOnly: true });
try {
  // Keep every record and its revision in the same read snapshot, even while a worker writes.
  db.exec('BEGIN');
  const plan = planAlignmentRepairs(db);
  process.stdout.write(
    `${JSON.stringify({ dryRun: true, database, changes: plan.changedCount, ...plan.report }, null, 2)}\n`,
  );
} finally {
  db.close();
}
