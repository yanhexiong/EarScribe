import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createCurrentSchema } from './schema.js';
import { createSqliteStatisticsReadModel } from './statistics-read-model.js';

const from = '2026-10-01T00:00:00.000Z';
const to = '2026-10-31T23:59:59.999Z';

describe('SQLite statistics read model', () => {
  it('applies learner and date windows, invalidations, latest labels, and due-card rules in SQL', () => {
    const db = new DatabaseSync(':memory:');
    createCurrentSchema(db);
    insertRow(db, 'segments', 'segment-a', 0, { json: { text: 'Dogs bark.' } });
    insertRow(db, 'segments', 'segment-b', 1, { json: { text: 'Cats purr.' } });
    insertRow(db, 'blanks', 'blank-a', 0, {
      segmentId: 'segment-a',
      json: {
        answer: 'dogs',
        startOffset: 0,
        endOffset: 4,
        targetLemma: 'dog',
        partOfSpeechHint: 'noun',
      },
    });
    insertRow(db, 'blanks', 'blank-b', 1, {
      segmentId: 'segment-b',
      json: {
        answer: 'cats',
        startOffset: 0,
        endOffset: 4,
        targetLemma: 'cat',
        partOfSpeechHint: 'noun',
      },
    });
    insertRow(db, 'attempts', 'attempt-in-range', 0, {
      learnerId: 'local',
      json: {
        submittedAt: '2026-10-12T10:00:00.000Z',
        outcomes: [
          { blankId: 'blank-a', state: 'answered', isCorrect: true },
          { blankId: 'blank-a', state: 'skipped', isCorrect: false },
          { blankId: 'blank-b', state: 'empty', isCorrect: false },
        ],
      },
    });
    insertRow(db, 'attempts', 'attempt-out-of-range', 1, {
      learnerId: 'local',
      json: {
        submittedAt: '2026-09-30T23:59:59.999Z',
        outcomes: [{ blankId: 'blank-a', state: 'answered', isCorrect: true }],
      },
    });
    insertRow(db, 'attempts', 'attempt-other-learner', 2, {
      learnerId: 'other',
      json: {
        submittedAt: '2026-10-12T10:00:00.000Z',
        outcomes: [{ blankId: 'blank-a', state: 'answered', isCorrect: true }],
      },
    });
    insertOutcome(db, 'attempt-in-range', 0, 'local', '2026-10-12T10:00:00.000Z', {
      blankId: 'blank-a',
      state: 'answered',
      isCorrect: true,
      formTag: 'noun_plural_omission',
    });
    insertOutcome(db, 'attempt-in-range', 1, 'local', '2026-10-12T10:00:00.000Z', {
      blankId: 'blank-a',
      state: 'skipped',
      isCorrect: false,
      formTag: 'noun_plural_omission',
    });
    insertOutcome(db, 'attempt-in-range', 2, 'local', '2026-10-12T10:00:00.000Z', {
      blankId: 'blank-b',
      state: 'empty',
      isCorrect: false,
      formTag: 'noun_plural_omission',
    });
    insertOutcome(db, 'attempt-out-of-range', 0, 'local', '2026-09-30T23:59:59.999Z', {
      blankId: 'blank-a',
      state: 'answered',
      isCorrect: true,
      formTag: 'noun_plural_omission',
    });
    insertOutcome(db, 'attempt-other-learner', 0, 'other', '2026-10-12T10:00:00.000Z', {
      blankId: 'blank-a',
      state: 'answered',
      isCorrect: true,
      formTag: 'noun_plural_omission',
    });
    insertRow(db, 'errorObservations', 'invalidated-outside-window', 0, {
      learnerId: 'local',
      attemptId: 'attempt-in-range',
      json: {
        blankId: 'blank-b',
        observedAt: '2026-09-01T00:00:00.000Z',
        invalidatedAt: '2026-09-02T00:00:00.000Z',
        deletedAt: '2026-09-03T00:00:00.000Z',
      },
    });
    insertRow(db, 'errorObservations', 'active-observation', 1, {
      learnerId: 'local',
      attemptId: 'attempt-in-range',
      json: {
        blankId: 'blank-a',
        observedAt: '2026-10-12T10:00:00.000Z',
        invalidatedAt: null,
        deletedAt: null,
      },
    });
    insertRow(db, 'errorObservations', 'deleted-observation', 2, {
      learnerId: 'local',
      attemptId: 'attempt-in-range',
      json: {
        blankId: 'blank-b',
        observedAt: '2026-10-12T10:00:00.000Z',
        invalidatedAt: null,
        deletedAt: '2026-10-13T00:00:00.000Z',
      },
    });
    insertRow(db, 'errorAnalyses', 'analysis-old', 0, {
      observationId: 'active-observation',
      json: {
        version: 1,
        formLabels: [{ tag: 'wrong_word', status: 'suggested' }],
        causeLabels: [],
      },
    });
    insertRow(db, 'errorAnalyses', 'analysis-latest', 1, {
      observationId: 'active-observation',
      json: {
        version: 2,
        formLabels: [
          { tag: 'wrong_word', status: 'suggested' },
          { tag: 'wrong_word', status: 'confirmed' },
          { tag: 'unanswered', status: 'rejected' },
        ],
        causeLabels: [
          { tag: 'typing_slip', status: 'confirmed' },
          { tag: 'typing_slip', status: 'confirmed' },
          { tag: 'uncertain', status: 'suggested' },
        ],
      },
    });
    insertRow(db, 'errorAnalyses', 'analysis-latest-tie-later', 2, {
      observationId: 'active-observation',
      json: {
        version: 2,
        formLabels: [{ tag: 'unanswered', status: 'confirmed' }],
        causeLabels: [],
      },
    });
    insertRow(db, 'reviewCards', 'due-card', 0, {
      learnerId: 'local',
      json: { status: 'review', dueAt: '2026-10-01T00:00:00.000Z' },
    });
    insertRow(db, 'reviewCards', 'future-card', 1, {
      learnerId: 'local',
      json: { status: 'new', dueAt: '2026-12-01T00:00:00.000Z' },
    });
    insertRow(db, 'reviewCards', 'suspended-card', 2, {
      learnerId: 'local',
      json: { status: 'suspended', dueAt: '2026-10-01T00:00:00.000Z' },
    });
    insertRow(db, 'reviewCards', 'other-learner-card', 3, {
      learnerId: 'other',
      json: { status: 'review', dueAt: '2026-10-01T00:00:00.000Z' },
    });

    const projection = createSqliteStatisticsReadModel(db).load(
      {
        learnerId: 'local',
        from,
        to,
      },
      '2026-10-31T00:00:00.000Z',
    );
    db.close();

    expect(projection).toEqual({
      submittedBlankCount: 2,
      correctBlankCount: 1,
      unansweredBlankCount: 1,
      distinctErrorObservationCount: 1,
      dueReviewCount: 1,
      errorFormCounts: { wrong_word: 1 },
      causeCounts: { typing_slip: 1 },
      errorFormOpportunityCounts: { noun_plural_omission: 2 },
    });
  });
});

function insertRow(
  db: DatabaseSync,
  entity: string,
  id: string,
  position: number,
  fields: {
    segmentId?: string;
    attemptId?: string;
    observationId?: string;
    learnerId?: string;
    json: Record<string, unknown>;
  },
): void {
  db.prepare(
    `
    INSERT INTO state_rows(entity,id,position,segment_id,attempt_id,observation_id,learner_id,json)
    VALUES(?,?,?,?,?,?,?,?)
  `,
  ).run(
    entity,
    id,
    position,
    fields.segmentId ?? null,
    fields.attemptId ?? null,
    fields.observationId ?? null,
    fields.learnerId ?? null,
    JSON.stringify(fields.json),
  );
}

function insertOutcome(
  db: DatabaseSync,
  attemptId: string,
  outcomePosition: number,
  learnerId: string,
  submittedAt: string,
  outcome: {
    blankId: string;
    state: 'answered' | 'empty' | 'skipped';
    isCorrect: boolean;
    formTag: 'noun_plural_omission' | 'verb_inflection_difference' | null;
  },
): void {
  db.prepare(
    `
    INSERT INTO statistics_attempt_outcomes(
      attempt_id,outcome_position,learner_id,submitted_at,blank_id,is_correct,state,form_tag
    ) VALUES(?,?,?,?,?,?,?,?)
  `,
  ).run(
    attemptId,
    outcomePosition,
    learnerId,
    submittedAt,
    outcome.blankId,
    Number(outcome.isCorrect),
    outcome.state,
    outcome.formTag,
  );
}
