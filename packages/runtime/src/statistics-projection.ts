import type { BlankResponseState } from '@listening/contracts';
import {
  expectedOpportunityTagFromTarget,
  type LinguisticAnalyzerPort,
  type TargetEvidenceSource,
} from '@listening/domain';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { DerivedDefinition, StateRowChange } from '@listening/storage';
import {
  createSqliteTargetEvidenceSource,
  TARGET_EVIDENCE_ANALYZER_VERSION,
} from './target-evidence.js';
import {
  readTargetEvidenceInputs,
  type TargetEvidenceInputRecord,
} from './target-evidence-inputs.js';

interface ProjectionStatements {
  deleteAttempt: StatementSync;
  readAttempt: StatementSync;
  readAttemptsBatch: StatementSync;
  countAttempts: StatementSync;
  insertOutcome: StatementSync;
}

interface ProjectionDatabase {
  targetEvidence: TargetEvidenceSource;
  statements: ProjectionStatements;
}

interface AttemptOutcome {
  blankId: string;
  isCorrect: boolean;
  state: BlankResponseState;
}

interface AttemptProjection {
  id: string;
  learnerId: string;
  submittedAt: string;
  outcomes: AttemptOutcome[];
}

const databaseStates = new WeakMap<
  DatabaseSync,
  WeakMap<LinguisticAnalyzerPort, ProjectionDatabase>
>();
const maxSqlParameters = 300;

/** Persists attempt-level statistics inputs without decoding all attempts on each read. */
export function createStatisticsDefinition(analyzer: LinguisticAnalyzerPort): DerivedDefinition {
  return {
    name: 'statistics',
    version: TARGET_EVIDENCE_ANALYZER_VERSION,
    dependencies: ['attempts', 'blanks', 'segments'],
    after: ['target_evidence'],
    clear(db) {
      requireTransaction(db);
      db.prepare('DELETE FROM statistics_attempt_outcomes').run();
    },
    apply(db, changes) {
      requireTransaction(db);
      const projection = projectionFor(db, analyzer);
      if (changes.length === 0) return;

      const attemptIds = collectChangedAttemptIds(changes);
      const blankIds = collectChangedBlankIds(changes);
      const segmentIds = collectChangedSegmentIds(changes);
      collectBlankIdsForSegments(db, segmentIds, blankIds);
      collectAttemptIdsForBlanks(db, blankIds, attemptIds);
      if (attemptIds.size === 0) return;

      for (const attemptId of attemptIds) projection.statements.deleteAttempt.run(attemptId);
      const attempts = readAttemptsByIds(projection.statements, attemptIds);
      writeAttemptOutcomes(db, projection, attempts);
    },
    rebuildBatch(db, cursor, limit) {
      requireTransaction(db);
      const projection = projectionFor(db, analyzer);
      const rows = projection.statements.readAttemptsBatch.all(cursor ?? '', limit);
      const attempts = rows.map(decodeAttemptRow);
      for (const attempt of attempts) projection.statements.deleteAttempt.run(attempt.id);
      writeAttemptOutcomes(db, projection, attempts);
      const totalRow = projection.statements.countAttempts.get();
      if (!isRecord(totalRow) || typeof totalRow.total !== 'number')
        throw new Error('统计投影重建总数无效');
      return {
        cursor: attempts.at(-1)?.id ?? cursor,
        processed: attempts.length,
        total: totalRow.total,
        done: attempts.length < limit,
      };
    },
  };
}

function projectionFor(db: DatabaseSync, analyzer: LinguisticAnalyzerPort): ProjectionDatabase {
  let analyzerStates = databaseStates.get(db);
  if (!analyzerStates) {
    analyzerStates = new WeakMap();
    databaseStates.set(db, analyzerStates);
  }
  let projection = analyzerStates.get(analyzer);
  if (projection) return projection;

  projection = {
    targetEvidence: createSqliteTargetEvidenceSource(db, analyzer),
    statements: {
      deleteAttempt: db.prepare('DELETE FROM statistics_attempt_outcomes WHERE attempt_id=?'),
      readAttempt: db.prepare("SELECT id,json FROM state_rows WHERE entity='attempts' AND id=?"),
      readAttemptsBatch: db.prepare(
        "SELECT id,json FROM state_rows WHERE entity='attempts' AND id>? ORDER BY id LIMIT ?",
      ),
      countAttempts: db.prepare("SELECT count(*) AS total FROM state_rows WHERE entity='attempts'"),
      insertOutcome: db.prepare(`
        INSERT INTO statistics_attempt_outcomes(
          attempt_id,outcome_position,learner_id,submitted_at,blank_id,is_correct,state,form_tag
        ) VALUES (?,?,?,?,?,?,?,?)
      `),
    },
  };
  analyzerStates.set(analyzer, projection);
  return projection;
}

function writeAttemptOutcomes(
  db: DatabaseSync,
  projection: ProjectionDatabase,
  attempts: readonly AttemptProjection[],
): void {
  if (attempts.length === 0) return;
  const blankIds = new Set(
    attempts.flatMap((attempt) => attempt.outcomes.map((outcome) => outcome.blankId)),
  );
  const targets = readBlankTargets(db, blankIds);
  const evidenceByBlank = projection.targetEvidence.getMany(
    [...targets.values()].map((target) => target.request),
  );
  const formTags = new Map<string, string | null>();
  for (const [blankId, target] of targets) {
    const evidence = evidenceByBlank.get(blankId);
    formTags.set(
      blankId,
      evidence
        ? expectedOpportunityTagFromTarget(
            {
              answer: target.answer,
              ...(target.partOfSpeechHint === undefined
                ? {}
                : { partOfSpeechHint: target.partOfSpeechHint }),
            },
            evidence,
          )
        : null,
    );
  }

  for (const attempt of attempts) {
    for (const [outcomePosition, outcome] of attempt.outcomes.entries()) {
      projection.statements.insertOutcome.run(
        attempt.id,
        outcomePosition,
        attempt.learnerId,
        attempt.submittedAt,
        outcome.blankId,
        Number(outcome.isCorrect),
        outcome.state,
        formTags.get(outcome.blankId) ?? null,
      );
    }
  }
}

function readBlankTargets(
  db: DatabaseSync,
  blankIds: ReadonlySet<string>,
): Map<string, TargetEvidenceInputRecord> {
  return new Map(
    readTargetEvidenceInputs(db, [...blankIds]).map((target) => [target.request.blankId, target]),
  );
}

function readAttemptsByIds(
  statements: ProjectionStatements,
  attemptIds: ReadonlySet<string>,
): AttemptProjection[] {
  const attempts: AttemptProjection[] = [];
  for (const attemptId of attemptIds) {
    const row = statements.readAttempt.get(attemptId);
    if (row === undefined) continue;
    attempts.push(decodeAttemptRow(row));
  }
  return attempts;
}

function collectChangedAttemptIds(changes: readonly StateRowChange[]): Set<string> {
  const ids = new Set<string>();
  for (const change of changes) {
    if (entityOf(change) !== 'attempts') continue;
    const row = change.current ?? change.previous;
    if (row) ids.add(row.id);
  }
  return ids;
}

function collectChangedBlankIds(changes: readonly StateRowChange[]): Set<string> {
  const ids = new Set<string>();
  for (const change of changes) {
    if (entityOf(change) !== 'blanks') continue;
    const row = change.current ?? change.previous;
    if (row) ids.add(row.id);
  }
  return ids;
}

function collectChangedSegmentIds(changes: readonly StateRowChange[]): Set<string> {
  const ids = new Set<string>();
  for (const change of changes) {
    if (entityOf(change) !== 'segments') continue;
    if (change.previous) ids.add(change.previous.id);
    if (change.current) ids.add(change.current.id);
  }
  return ids;
}

function entityOf(change: StateRowChange): string | undefined {
  return change.current?.entity ?? change.previous?.entity;
}

function collectBlankIdsForSegments(
  db: DatabaseSync,
  segmentIds: ReadonlySet<string>,
  blankIds: Set<string>,
): void {
  for (const batch of chunks([...segmentIds], maxSqlParameters)) {
    if (batch.length === 0) continue;
    const rows = db
      .prepare(
        `SELECT id FROM state_rows WHERE entity='blanks' AND segment_id IN (${batch
          .map(() => '?')
          .join(',')})`,
      )
      .all(...batch);
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== 'string') throw new Error('统计投影中的挖空关联无效');
      blankIds.add(row.id);
    }
  }
}

function collectAttemptIdsForBlanks(
  db: DatabaseSync,
  blankIds: ReadonlySet<string>,
  attemptIds: Set<string>,
): void {
  for (const batch of chunks([...blankIds], maxSqlParameters)) {
    if (batch.length === 0) continue;
    const rows = db
      .prepare(
        `SELECT DISTINCT attempt_id FROM statistics_attempt_outcomes
        WHERE blank_id IN (${batch.map(() => '?').join(',')})`,
      )
      .all(...batch);
    for (const row of rows) {
      if (!isRecord(row) || typeof row.attempt_id !== 'string')
        throw new Error('统计投影中的作答关联无效');
      attemptIds.add(row.attempt_id);
    }
  }
}

function decodeAttemptRow(value: unknown): AttemptProjection {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.json !== 'string')
    throw new Error('统计投影中的作答行无效');
  const attempt = parseObject(value.json, '作答');
  if (
    attempt.id !== value.id ||
    typeof attempt.learnerId !== 'string' ||
    typeof attempt.submittedAt !== 'string' ||
    !Number.isFinite(Date.parse(attempt.submittedAt)) ||
    !Array.isArray(attempt.outcomes)
  )
    throw new Error('统计投影中的作答字段无效');
  const outcomes = attempt.outcomes.map((item): AttemptOutcome => {
    if (
      !isRecord(item) ||
      typeof item.blankId !== 'string' ||
      typeof item.isCorrect !== 'boolean' ||
      !isBlankResponseState(item.state)
    )
      throw new Error('统计投影中的作答结果无效');
    return { blankId: item.blankId, isCorrect: item.isCorrect, state: item.state };
  });
  return {
    id: attempt.id,
    learnerId: attempt.learnerId,
    submittedAt: attempt.submittedAt,
    outcomes,
  };
}

function parseObject(json: string, name: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`统计投影中的${name}JSON无效`, { cause: error });
  }
  if (!isRecord(value)) throw new Error(`统计投影中的${name}格式无效`);
  return value;
}

function isBlankResponseState(value: unknown): value is BlankResponseState {
  return value === 'answered' || value === 'empty' || value === 'skipped';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size)
    result.push(items.slice(offset, offset + size));
  return result;
}

function requireTransaction(db: DatabaseSync): void {
  if (!db.isTransaction) throw new Error('统计投影必须在SQLite事务中维护');
}
