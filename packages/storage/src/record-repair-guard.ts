import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson } from './state-json.js';
import { isJsonRecord } from './record-json.js';
import type { RecordRepairPlan } from './record-types.js';

export function applyVerifiedRecordRepair(
  db: DatabaseSync,
  plan: RecordRepairPlan | undefined,
): number {
  if (!plan || plan.changedCount === 0) return 0;
  if (!Number.isSafeInteger(plan.changedCount) || plan.changedCount < 0)
    throw new Error('记录修复计划的变更数量无效');
  const before = authoritativeFingerprint(db);
  plan.apply();
  const after = authoritativeFingerprint(db);
  if (before !== after) throw new Error('记录修复意外修改了对齐记录以外的数据');
  return plan.changedCount;
}

function authoritativeFingerprint(db: DatabaseSync): string {
  const metadata = db.prepare('SELECT json,arrays_json FROM state_meta WHERE id=1').get();
  if (
    !isJsonRecord(metadata) ||
    typeof metadata.json !== 'string' ||
    typeof metadata.arrays_json !== 'string'
  )
    throw new Error('记录修复前后状态元数据无效');
  const stateRows = db
    .prepare('SELECT entity,id,position,json FROM state_rows ORDER BY entity,position,id')
    .all();
  const records = db
    .prepare(
      "SELECT collection,id,json FROM records WHERE collection<>'alignments' ORDER BY collection,id",
    )
    .all();
  const payloads = db
    .prepare(
      'SELECT collection,record_id,kind,payload_key,json FROM record_payloads ORDER BY collection,record_id,kind,payload_key',
    )
    .all();
  const alignmentIds = db
    .prepare("SELECT id FROM records WHERE collection='alignments' ORDER BY id")
    .all();
  return createHash('sha256')
    .update(canonicalJson({ metadata, stateRows, records, payloads, alignmentIds }))
    .digest('hex');
}
