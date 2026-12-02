import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { TargetEvidenceRepository } from './target-evidence-repository.js';

describe('TargetEvidenceRepository', () => {
  it('decodes identical cached payloads once while validating each request signature', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE target_evidence (
        blank_id TEXT PRIMARY KEY,
        analyzer_version TEXT NOT NULL,
        signature TEXT NOT NULL,
        evidence_json TEXT NOT NULL
      )
    `);
    const insert = db.prepare(
      'INSERT INTO target_evidence(blank_id,analyzer_version,signature,evidence_json) VALUES(?,?,?,?)',
    );
    const requests = Array.from({ length: 1000 }, (_, index) => ({
      blankId: `blank-${index}`,
      signature: `signature-${index}`,
    }));
    for (const request of requests)
      insert.run(request.blankId, 'v1', request.signature, '{"result":"shared"}');

    let decodeCalls = 0;
    const values = new TargetEvidenceRepository(db).getMany(
      requests,
      'v1',
      (value: unknown) => {
        decodeCalls += 1;
        if (
          typeof value === 'object' &&
          value !== null &&
          'result' in value &&
          value.result === 'shared'
        )
          return value.result;
        throw new Error('bad fixture value');
      },
      () => new Map(),
    );

    expect(values.size).toBe(requests.length);
    expect(values.get('blank-500')).toBe('shared');
    expect(decodeCalls).toBe(1);
    db.close();
  });
});
