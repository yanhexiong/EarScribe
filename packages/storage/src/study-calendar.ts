import type { SQLInputValue, DatabaseSync } from 'node:sqlite';
import type {
  StudyCalendarDictation,
  StudyCalendarError,
  StudyCalendarMastery,
  StudyCalendarReview,
  StudyCalendarTask,
} from '@listening/contracts';

interface CalendarRange {
  first: string;
  end: string;
  utcFrom: string;
  utcTo: string;
}

export function readStudyCalendar(db: DatabaseSync, learnerId: string, range: CalendarRange) {
  const run = <T>(sql: string, ...params: SQLInputValue[]): T[] =>
    db.prepare(sql).all(...params) as T[];
  const utc = [range.utcFrom, range.utcTo];
  const dictations = run<Omit<StudyCalendarDictation, 'accuracy'>>(
    `
    WITH activity AS (
      SELECT id AS sessionId, material_id, exercise_version_id, json_extract(json, '$.startedAt') AS occurredAt,
        'started' AS activity, 0 AS submittedBlankCount, 0 AS correctBlankCount, 0 AS wrongBlankCount
      FROM state_rows WHERE entity='sessions' AND learner_id=?
      UNION ALL
      SELECT session_id, material_id, exercise_version_id, json_extract(json, '$.submittedAt'), 'submitted',
        json_extract(json, '$.submittedBlankCount'), json_extract(json, '$.correctBlankCount'),
        json_extract(json, '$.wrongBlankCount')
      FROM state_rows WHERE entity='attempts' AND learner_id=?
      UNION ALL
      SELECT id, material_id, exercise_version_id, json_extract(json, '$.completedAt'), 'completed', 0, 0, 0
      FROM state_rows WHERE entity='sessions' AND learner_id=? AND json_extract(json, '$.status')='completed'
    )
    SELECT sessionId, occurredAt, activity, submittedBlankCount, correctBlankCount, wrongBlankCount,
      activity.material_id AS materialId, json_extract(material.json, '$.title') AS materialTitle,
      json_extract(exercise.json, '$.title') AS exerciseTitle
    FROM activity
    LEFT JOIN state_rows material ON material.entity='materials' AND material.id=activity.material_id
    LEFT JOIN state_rows exercise ON exercise.entity='exerciseVersions' AND exercise.id=activity.exercise_version_id
    WHERE julianday(occurredAt)>=julianday(?) AND julianday(occurredAt)<julianday(?)
    ORDER BY CASE activity WHEN 'started' THEN 0 WHEN 'submitted' THEN 1 ELSE 2 END
    `,
    learnerId,
    learnerId,
    learnerId,
    ...utc,
  );

  const reviews = run<
    Omit<StudyCalendarReview, 'isCorrect' | 'answered'> & {
      isCorrect: number;
      answered: number;
    }
  >(
    `
    WITH activity AS (
      SELECT id AS reviewAttemptId, card_id, json_extract(json, '$.observedAt') AS occurredAt,
        json_extract(json, '$.isCorrect') AS isCorrect, 1 AS answered, NULL AS rating
      FROM state_rows WHERE entity='reviewAttempts' AND learner_id=?
      UNION ALL
      SELECT attempt.id, attempt.card_id, json_extract(event.json, '$.reviewedAt'),
        json_extract(attempt.json, '$.isCorrect'), 0, json_extract(event.json, '$.rating')
      FROM state_rows attempt
      JOIN state_rows event ON event.entity='reviewEvents' AND event.review_attempt_id=attempt.id
      WHERE attempt.entity='reviewAttempts' AND attempt.learner_id=?
    )
    SELECT reviewAttemptId, activity.card_id AS cardId, occurredAt, isCorrect, answered, rating,
      json_extract(item.json, '$.targetText') AS target, item.material_id AS materialId,
      json_extract(material.json, '$.title') AS materialTitle
    FROM activity
    LEFT JOIN state_rows card ON card.entity='reviewCards' AND card.id=activity.card_id
    LEFT JOIN state_rows item ON item.entity='learningItems' AND item.id=card.learning_item_id
    LEFT JOIN state_rows material ON material.entity='materials' AND material.id=item.material_id
    WHERE julianday(occurredAt)>=julianday(?) AND julianday(occurredAt)<julianday(?)
    `,
    learnerId,
    learnerId,
    ...utc,
  ).map((review) => ({
    ...review,
    answered: Boolean(review.answered),
    isCorrect: Boolean(review.isCorrect),
  }));

  const errors = run<StudyCalendarError>(
    `
    SELECT observation.id AS observationId, json_extract(observation.json, '$.observedAt') AS occurredAt,
      json_extract(observation.json, '$.source') AS source,
      json_extract(observation.json, '$.canonicalAnswer') AS expectedAnswer,
      json_extract(observation.json, '$.rawAnswer') AS answer, attempt.session_id AS sessionId,
      review.card_id AS cardId, observation.material_id AS materialId,
      json_extract(material.json, '$.title') AS materialTitle
    FROM state_rows observation
    LEFT JOIN state_rows attempt ON attempt.entity='attempts' AND attempt.id=observation.attempt_id
    LEFT JOIN state_rows review ON review.entity='reviewAttempts' AND review.id=observation.review_attempt_id
    LEFT JOIN state_rows material ON material.entity='materials' AND material.id=observation.material_id
    WHERE observation.entity='errorObservations' AND observation.learner_id=?
      AND json_extract(observation.json, '$.deletedAt') IS NULL
      AND json_extract(observation.json, '$.invalidatedAt') IS NULL
      AND julianday(occurredAt)>=julianday(?) AND julianday(occurredAt)<julianday(?)
    `,
    learnerId,
    ...utc,
  );

  const masteryCandidates = run<StudyCalendarMastery & { contextKey: string | null }>(
    `
    SELECT success.source || ':' || success.source_id || ':' || success.blank_id AS id,
      success.observed_at AS occurredAt, success.key AS target, success.source, success.context_key AS contextKey,
      attempt.session_id AS sessionId,
      success.card_id AS cardId, revision.material_id AS materialId, json_extract(material.json, '$.title') AS materialTitle
    FROM history_successes success
    LEFT JOIN state_rows attempt ON attempt.entity='attempts' AND success.source='dictation' AND attempt.id=success.source_id
    LEFT JOIN state_rows revision ON revision.entity='materialRevisions' AND revision.id=success.revision_id
    LEFT JOIN state_rows material ON material.entity='materials' AND material.id=revision.material_id
    WHERE success.learner_id=? AND success.kind='lexical_item'
      AND success.observed_at>=? AND success.observed_at<?
    `,
    learnerId,
    ...utc,
  );

  const earlierErrors =
    masteryCandidates.length === 0
      ? []
      : run<{
          target: string;
          occurredAt: string;
          contextKey: string | null;
        }>(
          `
    SELECT json_extract(observation.json, '$.observedAt') AS occurredAt,
      observation.material_id || ':' || observation.segment_id || ':'
        || json_extract(observation.json, '$.context.blankStartOffset') || ':'
        || json_extract(observation.json, '$.context.blankEndOffset') AS contextKey,
      COALESCE(
        NULLIF((SELECT json_extract(analysis.json, '$.lexicalKey')
          FROM state_rows analysis
          WHERE analysis.entity='errorAnalyses' AND analysis.observation_id=observation.id
          ORDER BY json_extract(analysis.json, '$.version') DESC, analysis.position LIMIT 1), ''),
        NULLIF(json_extract(item.json, '$.lexicalKey'), ''),
        json_extract(observation.json, '$.canonicalAnswer')
      ) AS target
    FROM state_rows observation
    LEFT JOIN state_rows item ON item.entity='learningItems' AND item.id=observation.learning_item_id
    WHERE observation.entity='errorObservations' AND observation.learner_id=?
      AND json_extract(observation.json, '$.deletedAt') IS NULL
      AND json_extract(observation.json, '$.invalidatedAt') IS NULL
      AND julianday(occurredAt)<julianday(?)
    `,
          learnerId,
          range.utcTo,
        );
  const planTasks = run<StudyCalendarTask>(
    `
    WITH planned AS (
      SELECT json_extract(task.value, '$.id') AS id, json_extract(task.value, '$.title') AS title,
        json_extract(task.value, '$.kind') AS kind, json_extract(plan.json, '$.date') AS plannedDate,
        json_extract(plan.json, '$.createdAt') AS plannedAt,
        json_extract(task.value, '$.estimatedMinutes') AS estimatedMinutes,
        json_extract(task.value, '$.reviewCardId') AS reviewCardId,
        json_extract(task.value, '$.reviewCardVersion') AS reviewCardVersion,
        json_extract(task.value, '$.exerciseVersionId') AS exerciseVersionId
      FROM state_rows plan, json_each(plan.json, '$.tasks') task
      WHERE plan.entity='library.plans' AND plan.learner_id=?
        AND ((plannedDate>=? AND plannedDate<?) OR julianday(plannedAt)<julianday(?))
    ),
    completion AS (
      SELECT planned.*,
        (SELECT session.id FROM state_rows session
          WHERE planned.kind='study' AND session.entity='sessions' AND session.learner_id=?
            AND session.exercise_version_id=planned.exerciseVersionId
            AND json_extract(session.json, '$.status')='completed'
            AND julianday(json_extract(session.json, '$.completedAt'))>=julianday(planned.plannedAt)
          ORDER BY julianday(json_extract(session.json, '$.completedAt')), session.id LIMIT 1
        ) AS sessionId,
        (SELECT event.id FROM state_rows event
          WHERE planned.kind='review' AND event.entity='reviewEvents' AND event.card_id=planned.reviewCardId
            AND json_extract(event.json, '$.priorCardVersion')>=planned.reviewCardVersion
            AND julianday(json_extract(event.json, '$.reviewedAt'))>=julianday(planned.plannedAt)
          ORDER BY julianday(json_extract(event.json, '$.reviewedAt')), event.id LIMIT 1
        ) AS reviewEventId
      FROM planned
    ), ranked AS (
      SELECT completion.*,
        row_number() OVER (
          PARTITION BY kind, sessionId, reviewEventId
          ORDER BY plannedDate DESC, julianday(plannedAt) DESC, completion.id
        ) AS completionRank
      FROM completion
    ), records AS (
      SELECT ranked.*,
        COALESCE(json_extract(event.json, '$.reviewedAt'), json_extract(session.json, '$.completedAt')) AS completedAt
      FROM ranked
      LEFT JOIN state_rows session ON session.entity='sessions' AND session.id=ranked.sessionId AND completionRank=1
      LEFT JOIN state_rows event ON event.entity='reviewEvents' AND event.id=ranked.reviewEventId AND completionRank=1
    )
    SELECT id, title, kind, plannedDate, plannedAt, estimatedMinutes, completedAt,
      CASE WHEN completedAt IS NOT NULL THEN sessionId END AS sessionId, reviewCardId
    FROM records
    WHERE (plannedDate>=? AND plannedDate<?)
      OR (julianday(completedAt)>=julianday(?) AND julianday(completedAt)<julianday(?))
    ORDER BY plannedDate, id
    `,
    learnerId,
    range.first,
    range.end,
    range.utcTo,
    learnerId,
    range.first,
    range.end,
    ...utc,
  );

  return { dictations, reviews, errors, masteryCandidates, earlierErrors, planTasks };
}
