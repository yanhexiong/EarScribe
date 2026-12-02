import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { StudyCalendarDay, StudyCalendarMonth } from '@listening/contracts';
import { expect, it } from 'vitest';
import { drainDerivedDataForTest } from '../../../tests/helpers/derived-data.js';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { buildServer } from './server.js';

function seedCalendar(db: DatabaseSync) {
  const insert = db.prepare(`
    INSERT INTO state_rows(entity,id,position,learner_id,material_id,exercise_version_id,
      segment_id,session_id,attempt_id,learning_item_id,observation_id,review_attempt_id,card_id,json)
    VALUES (?,?,0,?,?,?,?,?,?,?,?,?,?,?)
  `);
  interface Relations {
    material?: string;
    version?: string;
    segment?: string;
    session?: string;
    attempt?: string;
    item?: string;
    observation?: string;
    reviewAttempt?: string;
    card?: string;
    learner?: string;
  }
  function add(entity: string, id: string, values: object, links: Relations = {}) {
    insert.run(
      entity,
      id,
      links.learner ?? 'local',
      links.material ?? 'material',
      links.version ?? null,
      links.segment ?? null,
      links.session ?? null,
      links.attempt ?? null,
      links.item ?? null,
      links.observation ?? null,
      links.reviewAttempt ?? null,
      links.card ?? null,
      JSON.stringify({ id, ...values }),
    );
  }
  add('materials', 'material', { title: 'New York English' });
  add('materialRevisions', 'revision', {});
  add('exerciseVersions', 'exercise', { title: 'Unit 1' });
  add(
    'sessions',
    'session',
    {
      status: 'completed',
      startedAt: '2026-03-08T03:00:00.000Z',
      completedAt: '2026-03-08T06:10:00.000Z',
    },
    { version: 'exercise' },
  );
  add(
    'attempts',
    'attempt',
    {
      submittedAt: '2026-03-08T05:10:00.000Z',
      submittedBlankCount: 4,
      correctBlankCount: 3,
      wrongBlankCount: 1,
    },
    { session: 'session', segment: 'segment' },
  );
  add(
    'attempts',
    'attempt-second',
    {
      submittedAt: '2026-03-08T05:20:00.000Z',
      submittedBlankCount: 2,
      correctBlankCount: 1,
      wrongBlankCount: 1,
    },
    { session: 'session' },
  );
  add(
    'attempts',
    'another-learner',
    {
      submittedAt: '2026-03-08T05:20:00.000Z',
      submittedBlankCount: 75,
      correctBlankCount: 75,
      wrongBlankCount: 0,
    },
    { session: 'elsewhere', learner: 'someone-else' },
  );
  add('learningItems', 'item', { lexicalKey: 'apples', targetText: 'apples' });
  add(
    'errorAnalyses',
    'analysis-old',
    { version: 2, lexicalKey: 'orange' },
    { observation: 'error' },
  );
  add(
    'errorAnalyses',
    'analysis-current',
    { version: 3, lexicalKey: ' ＡＰＰＬＥＳ! ' },
    { observation: 'error' },
  );
  add('reviewCards', 'card', {}, { item: 'item' });
  add(
    'reviewAttempts',
    'review',
    {
      observedAt: '2026-03-08T04:59:00.000Z',
      isCorrect: true,
    },
    { card: 'card' },
  );
  add(
    'reviewEvents',
    'rating',
    {
      reviewedAt: '2026-03-08T07:00:00.000Z',
      rating: 'good',
      priorCardVersion: 2,
    },
    { card: 'card', reviewAttempt: 'review' },
  );
  const error = {
    observedAt: '2026-03-08T05:15:00.000Z',
    canonicalAnswer: 'apples',
    rawAnswer: 'apple',
    source: 'dictation',
    context: { blankStartOffset: 2, blankEndOffset: 8 },
    invalidatedAt: null,
  };
  add('errorObservations', 'error', error, {
    attempt: 'attempt',
    item: 'item',
    segment: 'segment',
  });
  add(
    'errorObservations',
    'hidden',
    { ...error, deletedAt: '2026-03-09T00:00:00.000Z' },
    { item: 'item' },
  );
  add(
    'errorObservations',
    'invalidated',
    { ...error, invalidatedAt: '2026-03-09T00:00:00.000Z' },
    { item: 'item' },
  );
  const success = db.prepare(`
    INSERT INTO history_successes (source,source_id,blank_id,learner_id,kind,key,observed_at,context_key,
      segment_id,version_id,revision_id) VALUES ('dictation','attempt',?,'local','lexical_item','apples',?,?,
      'segment','exercise','revision')
  `);
  success.run('independent-blank', '2026-03-08T06:00:00.000Z', 'material:other:2:8');
  success.run('same-context', '2026-03-08T06:00:00.000Z', 'material:segment:2:8');
  success.run('before-error', '2026-03-08T05:05:00.000Z', 'material:other:2:8');
  add('library.plans', 'previous-plan', {
    date: '2026-03-06',
    createdAt: '2026-03-06T16:00:00.000Z',
    tasks: [
      {
        id: 'prior-study',
        title: 'Unit one',
        kind: 'study',
        estimatedMinutes: 15,
        exerciseVersionId: 'exercise',
      },
      {
        id: 'prior-review',
        title: 'Review unit one',
        kind: 'review',
        estimatedMinutes: 1,
        reviewCardId: 'card',
        reviewCardVersion: 2,
      },
    ],
  });
  add('library.plans', 'plan', {
    date: '2026-03-07',
    createdAt: '2026-03-07T16:00:00.000Z',
    tasks: [
      {
        id: 'study',
        title: 'Unit one',
        kind: 'study',
        estimatedMinutes: 15,
        exerciseVersionId: 'exercise',
      },
      {
        id: 'review-task',
        title: 'Review unit one',
        kind: 'review',
        estimatedMinutes: 1,
        reviewCardId: 'card',
        reviewCardVersion: 2,
      },
      {
        id: 'pending',
        title: 'Unit two',
        kind: 'study',
        estimatedMinutes: 8,
        exerciseVersionId: 'exercise-2',
      },
    ],
  });
}

it('projects persisted SQLite records into month counts and local day details', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-study-calendar-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    seedCalendar(runtime.store.db);
    const zone = '&timeZone=America%2FNew_York';
    const queryDay = async (date: string) => {
      const response = await server.inject('/api/v1/study-calendar/day?date=' + date + zone);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ data: StudyCalendarDay }>().data;
    };
    const month = await server.inject('/api/v1/study-calendar/month?month=2026-03' + zone);
    expect(month.statusCode, month.body).toBe(200);
    const march = month.json<{ data: StudyCalendarMonth }>().data;
    expect(march.days).toMatchObject([
      { date: '2026-03-06', plannedTaskCount: 2, completedTaskCount: 0 },
      {
        date: '2026-03-07',
        dictationCount: 1,
        reviewCount: 1,
        errorCount: 0,
        plannedTaskCount: 3,
        completedTaskCount: 0,
      },
      {
        date: '2026-03-08',
        dictationCount: 1,
        reviewCount: 1,
        errorCount: 1,
        masteryCount: 1,
        plannedTaskCount: 0,
        completedTaskCount: 2,
      },
    ]);

    const saturday = await queryDay('2026-03-07');
    expect(saturday.dictations).toMatchObject([
      { sessionId: 'session', activity: 'started', accuracy: null },
    ]);
    expect(saturday.reviews).toMatchObject([{ answered: true, isCorrect: true, rating: null }]);
    expect(saturday.planTasks).toHaveLength(3);

    const sunday = await queryDay('2026-03-08');
    expect(sunday.summary).toEqual(march.days[2]);
    const friday = await queryDay('2026-03-06');
    expect(friday.planTasks).toMatchObject([
      { id: 'prior-review', completedAt: null },
      { id: 'prior-study', completedAt: null },
    ]);
    expect(sunday.dictations).toMatchObject([
      {
        sessionId: 'session',
        activity: 'completed',
        materialTitle: 'New York English',
        exerciseTitle: 'Unit 1',
        accuracy: 4 / 6,
        correctBlankCount: 4,
        submittedBlankCount: 6,
        wrongBlankCount: 2,
      },
    ]);
    expect(sunday.reviews).toMatchObject([
      { answered: false, rating: 'good', cardId: 'card', target: 'apples' },
    ]);
    expect(sunday.errors).toMatchObject([
      { observationId: 'error', expectedAnswer: 'apples', sessionId: 'session' },
    ]);
    expect(sunday.mastery).toMatchObject([
      { id: 'dictation:attempt:independent-blank', target: 'apples' },
    ]);
    expect(sunday.planTasks).toMatchObject([
      { id: 'review-task', plannedDate: '2026-03-07', completedAt: '2026-03-08T07:00:00.000Z' },
      { id: 'study', plannedDate: '2026-03-07', completedAt: '2026-03-08T06:10:00.000Z' },
    ]);

    const empty = await queryDay('2026-03-09');
    expect(empty).toMatchObject({
      date: '2026-03-09',
      dictations: [],
      reviews: [],
      errors: [],
      mastery: [],
      planTasks: [],
    });
    const utc = await server.inject('/api/v1/study-calendar/day?date=2026-03-08&timeZone=UTC');
    expect(utc.json<{ data: StudyCalendarDay }>().data.reviews).toMatchObject([
      { answered: true, rating: 'good' },
    ]);
    for (const query of [
      'day?date=2026-02-29',
      'day?date=2026-03',
      'month?month=2026-03-08',
      'month?month=2026-13',
      'day?date=2026-03-08&timeZone=Invalid%2FWherever',
    ]) {
      expect((await server.inject('/api/v1/study-calendar/' + query)).statusCode).toBe(400);
    }
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('reports history rebuilding before returning an incomplete calendar snapshot', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'listening-calendar-rebuild-'));
  const { server, runtime } = await buildServer({ dataDir, serveWeb: false });
  const routes = [
    '/api/v1/study-calendar/month?month=2026-12',
    '/api/v1/study-calendar/day?date=2026-12-02',
  ];
  try {
    for (const route of routes) {
      const response = await server.inject(route);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ data: null, rebuilding: expect.any(Object) });
    }
    drainDerivedDataForTest(runtime);
    for (const route of routes) {
      const response = await server.inject(route);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ data: expect.any(Object) });
    }
  } finally {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
