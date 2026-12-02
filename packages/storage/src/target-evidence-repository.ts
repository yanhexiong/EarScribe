import type { DatabaseSync } from 'node:sqlite';

export interface TargetEvidenceKey {
  blankId: string;
  signature: string;
}

export class TargetEvidenceRepository {
  private singleSelect: ReturnType<DatabaseSync['prepare']> | undefined;
  private fullBatchSelect: ReturnType<DatabaseSync['prepare']> | undefined;

  constructor(private readonly db: DatabaseSync) {}

  getMany<Value>(
    requests: readonly TargetEvidenceKey[],
    analyzerVersion: string,
    decode: (value: unknown) => Value,
    compute: (missing: readonly TargetEvidenceKey[]) => ReadonlyMap<string, Value>,
  ): ReadonlyMap<string, Value> {
    const unique = new Map(requests.map((request) => [request.blankId, request]));
    if (unique.size === 0) return new Map();

    const values = new Map<string, Value>();
    const missing = new Map(unique);
    const ids = [...unique.keys()];
    const decodedByJson = new Map<string, { value: Value }>();
    const invalidJson = new Set<string>();
    const batchSize = 8000;
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      const statement = this.selectStatement(batch.length);
      const rows = statement.all(...(batch.length === 1 ? [batch[0]!] : batch));
      for (const row of rows) {
        if (
          !isRecord(row) ||
          typeof row.blank_id !== 'string' ||
          typeof row.analyzer_version !== 'string' ||
          typeof row.signature !== 'string' ||
          typeof row.evidence_json !== 'string'
        )
          continue;
        const request = unique.get(row.blank_id);
        if (
          !request ||
          row.analyzer_version !== analyzerVersion ||
          row.signature !== request.signature
        )
          continue;
        const cached = decodedByJson.get(row.evidence_json);
        if (cached) {
          values.set(row.blank_id, cached.value);
          missing.delete(row.blank_id);
          continue;
        }
        if (invalidJson.has(row.evidence_json)) continue;
        try {
          const value = decode(JSON.parse(row.evidence_json));
          decodedByJson.set(row.evidence_json, { value });
          values.set(row.blank_id, value);
          missing.delete(row.blank_id);
        } catch {
          invalidJson.add(row.evidence_json);
        }
      }
    }

    if (missing.size === 0) return values;
    const computed = compute([...missing.values()]);
    const insert = this.db.prepare(
      `INSERT INTO target_evidence(blank_id,analyzer_version,signature,evidence_json)
       VALUES(?,?,?,?) ON CONFLICT(blank_id) DO UPDATE SET
         analyzer_version=excluded.analyzer_version,
         signature=excluded.signature,
         evidence_json=excluded.evidence_json`,
    );
    for (const request of missing.values()) {
      const value = computed.get(request.blankId);
      if (value === undefined) throw new Error(`挖空目标证据缺失：${request.blankId}`);
      insert.run(request.blankId, analyzerVersion, request.signature, JSON.stringify(value));
      values.set(request.blankId, value);
    }
    return values;
  }

  deleteMany(blankIds: readonly string[]): void {
    const remove = this.db.prepare('DELETE FROM target_evidence WHERE blank_id=?');
    for (const blankId of new Set(blankIds)) remove.run(blankId);
  }

  clear(): void {
    this.db.prepare('DELETE FROM target_evidence').run();
  }

  private selectStatement(batchSize: number): ReturnType<DatabaseSync['prepare']> {
    if (batchSize === 1) {
      this.singleSelect ??= this.db.prepare(
        'SELECT blank_id,analyzer_version,signature,evidence_json FROM target_evidence WHERE blank_id IN (?)',
      );
      return this.singleSelect;
    }
    if (batchSize === 8000) {
      this.fullBatchSelect ??= this.db.prepare(
        `SELECT blank_id,analyzer_version,signature,evidence_json FROM target_evidence WHERE blank_id IN (${Array.from(
          { length: 8000 },
          () => '?',
        ).join(',')})`,
      );
      return this.fullBatchSelect;
    }
    const parameters = Array.from({ length: batchSize }, () => '?').join(',');
    return this.db.prepare(
      `SELECT blank_id,analyzer_version,signature,evidence_json FROM target_evidence WHERE blank_id IN (${parameters})`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
