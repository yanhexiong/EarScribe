import type { DatabaseSync } from 'node:sqlite';
import { batches } from './batches.js';

export interface DictationOutcome {
  blankId: string;
  answeredCorrectly: boolean;
}

export interface DictationSource {
  id: string;
  learnerId: string;
  segmentId: string;
  versionId: string;
  revisionId: string;
  materialId: string;
  observedAt: string;
  outcomes: DictationOutcome[];
}

export interface ReviewSource {
  id: string;
  learnerId: string;
  cardId: string;
  itemId: string;
  blankId: string;
  segmentId: string;
  versionId: string;
  revisionId: string;
  lexicalKey: string;
  observedAt: string;
}

export function readDictationSources(db: DatabaseSync, ids: readonly string[]): DictationSource[] {
  const result: DictationSource[] = [];
  for (const batch of batches(ids, 300)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    for (const value of db
      .prepare(
        `SELECT attempt.id,attempt.learner_id,attempt.segment_id,attempt.exercise_version_id,
          revision.id AS revision_id,material.id AS material_id,attempt.json
        FROM state_rows attempt
        JOIN state_rows version ON version.entity='exerciseVersions'
          AND version.id=attempt.exercise_version_id
        JOIN state_rows revision ON revision.entity='materialRevisions'
          AND revision.id=version.revision_id
        JOIN state_rows material ON material.entity='materials'
          AND material.id=revision.material_id
        WHERE attempt.entity='attempts' AND attempt.id IN (${placeholders})`,
      )
      .all(...batch)) {
      if (
        typeof value.id !== 'string' ||
        typeof value.learner_id !== 'string' ||
        typeof value.segment_id !== 'string' ||
        typeof value.exercise_version_id !== 'string' ||
        typeof value.revision_id !== 'string' ||
        typeof value.material_id !== 'string' ||
        typeof value.json !== 'string'
      )
        throw new Error('听写成功证据来源行格式无效');
      const attempt = parseObject(value.json, `听写作答 ${value.id}`);
      if (!Array.isArray(attempt.outcomes)) throw new Error(`听写作答 ${value.id} 的结果格式无效`);
      const outcomes: DictationOutcome[] = [];
      const seenBlankIds = new Set<string>();
      for (const outcome of attempt.outcomes) {
        if (!isObject(outcome) || typeof outcome.blankId !== 'string')
          throw new Error(`听写作答 ${value.id} 的空项格式无效`);
        if (outcome.isCorrect === true && outcome.state === 'answered') {
          if (seenBlankIds.has(outcome.blankId)) continue;
          seenBlankIds.add(outcome.blankId);
        }
        outcomes.push({
          blankId: outcome.blankId,
          answeredCorrectly: outcome.isCorrect === true && outcome.state === 'answered',
        });
      }
      result.push({
        id: value.id,
        learnerId: value.learner_id,
        segmentId: value.segment_id,
        versionId: value.exercise_version_id,
        revisionId: value.revision_id,
        materialId: value.material_id,
        observedAt: requiredString(attempt.submittedAt, `听写作答 ${value.id} 的时间`),
        outcomes,
      });
    }
  }
  return result;
}

export function readReviewSources(db: DatabaseSync, ids: readonly string[]): ReviewSource[] {
  const result: ReviewSource[] = [];
  for (const batch of batches(ids, 300)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    for (const value of db
      .prepare(
        `SELECT attempt.id AS id,attempt.learner_id AS learner_id,attempt.card_id AS card_id,
          attempt.json AS attempt_json,item.id AS item_id,
          json_extract(item.json,'$.blankId') AS blank_id,
          item.segment_id AS segment_id,item.exercise_version_id AS version_id,
          revision.id AS revision_id,item.json AS item_json
        FROM state_rows attempt
        JOIN state_rows card ON card.entity='reviewCards' AND card.id=attempt.card_id
        JOIN state_rows item ON item.entity='learningItems' AND item.id=card.learning_item_id
        JOIN state_rows version ON version.entity='exerciseVersions' AND version.id=item.exercise_version_id
        JOIN state_rows revision ON revision.entity='materialRevisions' AND revision.id=version.revision_id
        WHERE attempt.entity='reviewAttempts' AND attempt.id IN (${placeholders})`,
      )
      .all(...batch)) {
      if (
        typeof value.id !== 'string' ||
        typeof value.learner_id !== 'string' ||
        typeof value.card_id !== 'string' ||
        typeof value.item_id !== 'string' ||
        typeof value.blank_id !== 'string' ||
        typeof value.segment_id !== 'string' ||
        typeof value.version_id !== 'string' ||
        typeof value.revision_id !== 'string' ||
        typeof value.attempt_json !== 'string' ||
        typeof value.item_json !== 'string'
      )
        throw new Error('复习成功证据来源行格式无效');
      const attempt = parseObject(value.attempt_json, `复习作答 ${value.id}`);
      if (attempt.isCorrect !== true) continue;
      const item = parseObject(value.item_json, `学习项 ${value.item_id}`);
      const lexicalKey =
        typeof item.lexicalKey === 'string' && item.lexicalKey
          ? item.lexicalKey
          : requiredString(item.targetText, `学习项 ${value.item_id} 的词条`);
      result.push({
        id: value.id,
        learnerId: value.learner_id,
        cardId: value.card_id,
        itemId: value.item_id,
        blankId: value.blank_id,
        segmentId: value.segment_id,
        versionId: value.version_id,
        revisionId: value.revision_id,
        lexicalKey,
        observedAt: requiredString(attempt.observedAt, `复习作答 ${value.id} 的时间`),
      });
    }
  }
  return result;
}

function parseObject(json: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  if (isObject(value)) return value;
  throw new Error(`${label}格式无效`);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value === 'string') return value;
  throw new Error(`${label}格式无效`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
