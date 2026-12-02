import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createEmptyState } from '@listening/contracts';
import { createCurrentSchema } from './schema.js';
import { ensureQueryIndexes } from './query-indexes.js';
import { StateRepository } from './state-repository.js';
import { StateSelectionBuilder } from './state-selection.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function fixture(count: number) {
  return {
    probe: Array.from({ length: count }, (_, index) => ({
      id: `row-${String(index).padStart(4, '0')}`,
      revisionId: `revision-${index % 3}`,
      position: index,
    })),
  };
}

function database() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  createCurrentSchema(db);
  db.prepare("INSERT INTO state_meta(id,json,arrays_json) VALUES(1,'{}','[]')").run();
  const initial = fixture(1205);
  const repository = new StateRepository(initial, (sql) => db.prepare(sql));
  repository.replace(initial);
  return db;
}

describe('StateSelectionBuilder ordering', () => {
  it('looks up submission receipts by both request keys even with the append index present', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    createCurrentSchema(db);
    ensureQueryIndexes(db);
    db.prepare("INSERT INTO state_meta(id,json,arrays_json) VALUES(1,'{}','[]')").run();
    const initial = createEmptyState({
      id: 'local',
      timeZone: 'Asia/Shanghai',
      createdAt: '2026-10-30T00:00:00.000Z',
    });
    const statements: string[] = [];
    const repository = new StateRepository(initial, (sql) => {
      statements.push(sql);
      return db.prepare(sql);
    });
    repository.replace(initial);
    repository.load({
      aggregate: 'sessionSubmission',
      id: 'missing',
      learnerId: 'local',
      includeHistory: false,
      receipt: { operation: 'dictation.submit', submissionId: 'request-1' },
    });
    const sql = statements.find((statement) => statement.includes("entity='idempotencyReceipts'"));
    expect(sql).toBeDefined();
    if (!sql) throw new Error('Missing receipt query');
    expect(
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all('dictation.submit', 'request-1')
        .some(
          (row) =>
            typeof row.detail === 'string' &&
            row.detail.includes('state_rows_receipt_operation_submission') &&
            row.detail.includes('<expr>=? AND <expr>=?'),
        ),
    ).toBe(true);
  });

  it('uses ID and relation indexes without SQL sorting, then restores global row order across batches', () => {
    const db = database();
    const statements: string[] = [];
    const builder = new StateSelectionBuilder('{}', '["probe"]', (sql) => {
      statements.push(sql);
      return db.prepare(sql);
    });
    const ids = fixture(1205)
      .probe.map((row) => row.id)
      .reverse();

    builder.selectIds('probe', ids);
    builder.selectRelations('probe', 'revision_id', ['revision-2', 'revision-0', 'revision-1']);

    const selected = builder.entityRows('probe');
    expect(selected.map((row) => row.position)).toEqual(
      Array.from({ length: 1205 }, (_, index) => index),
    );
    expect(selected.map((row) => row.id)).toEqual(fixture(1205).probe.map((row) => row.id));
    expect(statements.every((sql) => !/ORDER BY position\b/u.test(sql))).toBe(true);

    const idPlan = db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM state_rows WHERE entity=? AND id IN (?,?)')
      .all('probe', 'row-0000', 'row-1204');
    const relationPlan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM state_rows WHERE entity=? AND revision_id IN (?,?)',
      )
      .all('probe', 'revision-0', 'revision-1');
    const idPlanDetails = idPlan.map((row) => String(row.detail));
    const relationPlanDetails = relationPlan.map((row) => String(row.detail));

    expect(idPlanDetails.some((detail) => /sqlite_autoindex_state_rows_1/u.test(detail))).toBe(
      true,
    );
    expect(relationPlanDetails.some((detail) => /state_rows_revision/u.test(detail))).toBe(true);
    expect(
      [...idPlanDetails, ...relationPlanDetails].some((detail) => /TEMP B-TREE/u.test(detail)),
    ).toBe(false);
  });
});
