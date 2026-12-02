import { DatabaseSync } from 'node:sqlite';
import type {
  LinguisticAnalyzerInput,
  LinguisticAnalyzerPort,
  LinguisticEvidence,
  LinguisticTargetInput,
  TargetLinguisticEvidence,
} from '@listening/domain';
import type { StateRowChange } from '@listening/storage';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSqliteTargetEvidenceSource,
  createTargetEvidenceDefinition,
} from './target-evidence.js';
import {
  computeTargetEvidenceAnalyzerVersion,
  readTargetEvidenceAnalyzerVersionInputs,
} from './target-evidence-version.mjs';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('derived target evidence', () => {
  it('rebuilds blanks in keyset batches and removes deleted blank cache rows', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`
      CREATE TABLE state_rows (
        entity TEXT NOT NULL,id TEXT NOT NULL,segment_id TEXT,json TEXT NOT NULL,
        PRIMARY KEY(entity,id)
      );
      CREATE TABLE target_evidence (
        blank_id TEXT PRIMARY KEY,
        analyzer_version TEXT NOT NULL,
        signature TEXT NOT NULL,
        evidence_json TEXT NOT NULL
      );
    `);
    insertSourceRow(db, 'segments', 'segment-a', null, { id: 'segment-a', text: 'Dogs run.' });
    const blankA = sourceRow('blanks', 'blank-a', 'segment-a', {
      id: 'blank-a',
      answer: 'Dogs',
      startOffset: 0,
      endOffset: 4,
      partOfSpeechHint: 'noun',
    });
    const blankB = sourceRow('blanks', 'blank-b', 'segment-a', {
      id: 'blank-b',
      answer: 'run',
      startOffset: 5,
      endOffset: 8,
      partOfSpeechHint: 'verb',
    });
    insertSourceRow(db, blankA.entity, blankA.id, blankA.segment_id, JSON.parse(blankA.json));
    insertSourceRow(db, blankB.entity, blankB.id, blankB.segment_id, JSON.parse(blankB.json));
    const analyzer: LinguisticAnalyzerPort = {
      inspectTarget(input) {
        return targetEvidence(input);
      },
      inspect(input) {
        return {
          ...targetEvidence(input),
          submittedTokens: [input.submittedAnswer],
          changes: [],
          submittedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const definition = createTargetEvidenceDefinition(analyzer);
    inTransaction(db, () => definition.clear(db));
    const first = inTransaction(db, () => definition.rebuildBatch(db, null, 1));
    expect(first).toEqual({ cursor: 'blank-a', processed: 1, total: 2, done: false });
    expect(db.prepare('SELECT blank_id FROM target_evidence').all()).toEqual([
      { blank_id: 'blank-a' },
    ]);

    db.prepare("DELETE FROM state_rows WHERE entity='blanks' AND id='blank-a'").run();
    const change: StateRowChange = { previous: blankA, current: null };
    inTransaction(db, () => definition.apply(db, [change]));
    expect(db.prepare('SELECT blank_id FROM target_evidence').all()).toEqual([]);
    expect(inTransaction(db, () => definition.rebuildBatch(db, first.cursor, 1))).toEqual({
      cursor: 'blank-b',
      processed: 1,
      total: 1,
      done: false,
    });
    expect(inTransaction(db, () => definition.rebuildBatch(db, 'blank-b', 1))).toEqual({
      cursor: 'blank-b',
      processed: 0,
      total: 1,
      done: true,
    });
    expect(db.prepare('SELECT blank_id FROM target_evidence').all()).toEqual([
      { blank_id: 'blank-b' },
    ]);
  });

  it('caches by blank id, validates its input signature, and reuses duplicate inputs', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);
    let inspections = 0;
    const analyzer: LinguisticAnalyzerPort = {
      inspectTarget(input) {
        inspections += 1;
        return targetEvidence(input);
      },
      inspect(input) {
        const target = targetEvidence(input);
        return {
          ...target,
          submittedTokens: [input.submittedAnswer],
          changes: [],
          submittedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const source = createSqliteTargetEvidenceSource(db, analyzer);
    const base = {
      contextText: 'Dogs run',
      targetStartOffset: 0,
      targetEndOffset: 4,
      expectedAnswer: 'Dogs',
      partOfSpeechHint: 'noun' as const,
    };

    db.exec('BEGIN DEFERRED');
    const initial = source.getMany([
      { ...base, blankId: 'blank-a' },
      { ...base, blankId: 'blank-b' },
    ]);
    db.exec('COMMIT');
    expect(initial.size).toBe(2);
    expect(inspections).toBe(1);
    expect(db.prepare('SELECT count(*) AS count FROM target_evidence').get()?.count).toBe(2);

    source.getMany([
      { ...base, blankId: 'blank-a' },
      { ...base, blankId: 'blank-b' },
    ]);
    expect(inspections).toBe(1);

    source.getMany([{ ...base, expectedAnswer: 'Cats', blankId: 'blank-a' }]);
    expect(inspections).toBe(2);
    expect(
      db.prepare('SELECT signature FROM target_evidence WHERE blank_id=?').get('blank-a')
        ?.signature,
    ).not.toBe(
      db.prepare('SELECT signature FROM target_evidence WHERE blank_id=?').get('blank-b')
        ?.signature,
    );
  });

  it('groups interleaved cache misses by sentence beyond the analyzer context LRU size', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);
    const taggedContexts = new Map<string, true>();
    const visitedContexts: string[] = [];
    let sentenceTagRuns = 0;
    const analyzer: LinguisticAnalyzerPort = {
      inspectTarget(input) {
        visitedContexts.push(input.contextText);
        if (taggedContexts.has(input.contextText)) {
          taggedContexts.delete(input.contextText);
          taggedContexts.set(input.contextText, true);
        } else {
          sentenceTagRuns += 1;
          taggedContexts.set(input.contextText, true);
          if (taggedContexts.size > 512) taggedContexts.delete(taggedContexts.keys().next().value!);
        }
        return targetEvidence(input);
      },
      inspect(input) {
        return {
          ...targetEvidence(input),
          submittedTokens: [input.submittedAnswer],
          changes: [],
          submittedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const requests = [
      {
        blankId: 'shared-first',
        contextText: 'shared sentence',
        targetStartOffset: 0,
        targetEndOffset: 6,
        expectedAnswer: 'shared',
      },
      ...Array.from({ length: 600 }, (_, index) => ({
        blankId: `other-${index}`,
        contextText: `other context ${index}`,
        targetStartOffset: 0,
        targetEndOffset: 5,
        expectedAnswer: 'other',
      })),
      {
        blankId: 'shared-second',
        contextText: 'shared sentence',
        targetStartOffset: 7,
        targetEndOffset: 15,
        expectedAnswer: 'sentence',
      },
    ];

    createSqliteTargetEvidenceSource(db, analyzer).getMany(requests);

    expect(visitedContexts.slice(0, 2)).toEqual(['shared sentence', 'shared sentence']);
    expect(sentenceTagRuns).toBe(601);
  });

  it('invalidates cached evidence when an installed dependency version changes', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);
    let inspections = 0;
    const analyzer: LinguisticAnalyzerPort = {
      inspectTarget(input) {
        inspections += 1;
        return targetEvidence(input);
      },
      inspect(input) {
        return {
          ...targetEvidence(input),
          submittedTokens: [input.submittedAnswer],
          changes: [],
          submittedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const inputs = readTargetEvidenceAnalyzerVersionInputs();
    const originalVersion = computeTargetEvidenceAnalyzerVersion(inputs);
    const changedVersion = computeTargetEvidenceAnalyzerVersion({
      ...inputs,
      packageVersions: {
        ...inputs.packageVersions,
        compromise: `${inputs.packageVersions.compromise}-changed`,
      },
    });
    const request = {
      blankId: 'blank-a',
      contextText: 'Dogs run',
      targetStartOffset: 0,
      targetEndOffset: 4,
      expectedAnswer: 'Dogs',
      partOfSpeechHint: 'noun' as const,
    };

    createSqliteTargetEvidenceSource(db, analyzer, originalVersion).getMany([request]);
    createSqliteTargetEvidenceSource(db, analyzer, changedVersion).getMany([request]);

    expect(inspections).toBe(2);
    expect(db.prepare('SELECT DISTINCT analyzer_version FROM target_evidence').all()).toEqual([
      { analyzer_version: changedVersion },
    ]);
  });
});

function sourceRow(
  entity: NonNullable<StateRowChange['current']>['entity'],
  id: string,
  segmentId: string | null,
  value: unknown,
): NonNullable<StateRowChange['current']> {
  return {
    entity,
    id,
    position: 0,
    material_id: null,
    revision_id: null,
    exercise_id: null,
    exercise_version_id: null,
    segment_id: segmentId,
    session_id: null,
    attempt_id: null,
    learning_item_id: null,
    observation_id: null,
    review_attempt_id: null,
    card_id: null,
    learner_id: null,
    shelf_id: null,
    parent_id: null,
    ordinal: null,
    json: JSON.stringify(value),
  };
}

function insertSourceRow(
  db: DatabaseSync,
  entity: NonNullable<StateRowChange['current']>['entity'],
  id: string,
  segmentId: string | null,
  value: unknown,
): void {
  db.prepare('INSERT INTO state_rows(entity,id,segment_id,json) VALUES(?,?,?,?)').run(
    entity,
    id,
    segmentId,
    JSON.stringify(value),
  );
}

function inTransaction<Result>(db: DatabaseSync, operation: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function targetEvidence(
  input: LinguisticTargetInput | LinguisticAnalyzerInput,
): TargetLinguisticEvidence {
  return {
    expectedTokens: [input.expectedAnswer],
    partOfSpeech: input.partOfSpeechHint ?? 'unknown',
    posEvidence: [],
    lemma: input.expectedAnswer.toLowerCase(),
    expectedNounSingular: null,
    expectedVerbInfinitive: null,
    expectedAdjectiveBase: null,
    expectedLooksLikeKnownWord: true,
  };
}
