import { DatabaseSync } from 'node:sqlite';
import type {
  LinguisticAnalyzerInput,
  LinguisticAnalyzerPort,
  LinguisticEvidence,
} from '@listening/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { readCurrentTargets } from './targets.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('history target analyzer input reuse', () => {
  it('groups missing analyses by sentence and keeps target lemma out of the cache key', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`
      CREATE TABLE state_rows (
        entity TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,
        material_id TEXT,revision_id TEXT,exercise_version_id TEXT,segment_id TEXT,json TEXT NOT NULL,
        PRIMARY KEY(entity,id)
      )
    `);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);
    insertRow(
      db,
      'materialRevisions',
      'revision-a',
      { id: 'revision-a', materialId: 'material-a' },
      {
        material_id: 'material-a',
      },
    );
    for (const versionId of [
      'version-a',
      'version-b',
      'version-c',
      'version-d',
      'version-e',
      'version-f',
    ])
      insertRow(
        db,
        'exerciseVersions',
        versionId,
        { id: versionId },
        {
          revision_id: 'revision-a',
        },
      );
    insertRow(db, 'segments', 'segment-a', { id: 'segment-a', text: 'dogs bark' });
    insertRow(db, 'segments', 'segment-b', { id: 'segment-b', text: 'dogs nap' });
    insertRow(db, 'segments', 'segment-c', { id: 'segment-c', text: 'dog bark' });
    const blankRows = [
      blank('blank-01', 'version-a', 'segment-a', 'dogs', 0, 4, 'noun', 'dog'),
      blank('blank-02', 'version-b', 'segment-a', 'dogs', 0, 4, 'noun', 'hound'),
      blank('blank-03', 'version-c', 'segment-b', 'dogs', 0, 4, 'noun', null),
      blank('blank-04', 'version-d', 'segment-a', 'dogs', 1, 5, 'noun', null),
      blank('blank-05', 'version-e', 'segment-c', 'dog', 0, 3, 'noun', null),
      blank('blank-06', 'version-f', 'segment-a', 'dogs', 0, 4, 'verb', null),
    ];
    for (const value of blankRows)
      insertRow(db, 'blanks', value.id, value, {
        segment_id: value.segmentId,
        exercise_version_id: value.exerciseVersionId,
      });

    const inspected: LinguisticAnalyzerInput[] = [];
    const analyzer: LinguisticAnalyzerPort = {
      inspect(input): LinguisticEvidence {
        inspected.push(input);
        return evidenceFor(input);
      },
    };

    const firstRead = readCurrentTargets(db, analyzer);
    expect(inspected).toEqual([
      input('dogs bark', 0, 4, 'dogs', 'noun'),
      input('dogs bark', 1, 5, 'dogs', 'noun'),
      input('dogs bark', 0, 4, 'dogs', 'verb'),
      input('dogs nap', 0, 4, 'dogs', 'noun'),
      input('dog bark', 0, 3, 'dog', 'noun'),
    ]);
    expect(firstRead.map((target) => target.lexicalKey)).toEqual([
      'dog',
      'hound',
      'dogs',
      'dogs',
      'dog',
      'dogs',
    ]);

    readCurrentTargets(db, analyzer);
    expect(inspected).toHaveLength(5);
    expect(db.prepare('SELECT count(*) AS count FROM target_evidence').get()?.count).toBe(6);

    const changedBlank = blankRows[0]!;
    const updated = { ...changedBlank, answer: 'cats' };
    db.prepare("UPDATE state_rows SET json=? WHERE entity='blanks' AND id=?").run(
      JSON.stringify(updated),
      changedBlank.id,
    );
    readCurrentTargets(db, analyzer, [changedBlank.id]);
    expect(inspected).toHaveLength(6);
  });
});

function blank(
  id: string,
  exerciseVersionId: string,
  segmentId: string,
  answer: string,
  startOffset: number,
  endOffset: number,
  partOfSpeechHint: 'noun' | 'verb',
  targetLemma: string | null,
) {
  return {
    id,
    exerciseVersionId,
    segmentId,
    answer,
    startOffset,
    endOffset,
    acceptedAnswers: [answer],
    targetLemma,
    partOfSpeechHint,
    metadataSource: 'user',
  };
}

function insertRow(
  db: DatabaseSync,
  entity: string,
  id: string,
  payload: unknown,
  relations: {
    material_id?: string;
    revision_id?: string;
    exercise_version_id?: string;
    segment_id?: string;
  } = {},
): void {
  db.prepare(
    `INSERT INTO state_rows(
      entity,id,position,material_id,revision_id,exercise_version_id,segment_id,json
    ) VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    entity,
    id,
    0,
    relations.material_id ?? null,
    relations.revision_id ?? null,
    relations.exercise_version_id ?? null,
    relations.segment_id ?? null,
    JSON.stringify(payload),
  );
}

function input(
  contextText: string,
  targetStartOffset: number,
  targetEndOffset: number,
  expectedAnswer: string,
  partOfSpeechHint: 'noun' | 'verb',
): LinguisticAnalyzerInput {
  return {
    contextText,
    targetStartOffset,
    targetEndOffset,
    expectedAnswer,
    submittedAnswer: expectedAnswer,
    partOfSpeechHint,
  };
}

function evidenceFor(value: LinguisticAnalyzerInput): LinguisticEvidence {
  return {
    expectedTokens: [value.expectedAnswer],
    submittedTokens: [value.submittedAnswer],
    changes: [],
    partOfSpeech: value.partOfSpeechHint ?? 'unknown',
    posEvidence: [],
    lemma: value.expectedAnswer.toLowerCase(),
    expectedNounSingular: value.expectedAnswer === 'dogs' ? 'dog' : null,
    expectedVerbInfinitive: value.partOfSpeechHint === 'verb' ? 'dog' : null,
    expectedAdjectiveBase: null,
    submittedLooksLikeKnownWord: true,
    expectedLooksLikeKnownWord: true,
    editDistance: null,
  };
}
