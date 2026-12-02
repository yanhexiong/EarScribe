import type { DatabaseSync } from 'node:sqlite';
import { batches } from './batches.js';

export interface SuccessSourceIds {
  dictation: Set<string>;
  review: Set<string>;
}

export function successfulBlankIdsForSources(
  db: DatabaseSync,
  sourceIds: SuccessSourceIds,
): Set<string> {
  const blankIds = new Set<string>();
  for (const batch of batches([...sourceIds.dictation], 300)) {
    if (batch.length === 0) continue;
    for (const row of db
      .prepare(
        `SELECT DISTINCT json_extract(outcome.value,'$.blankId') AS blank_id
        FROM state_rows attempt,json_each(attempt.json,'$.outcomes') outcome
        WHERE attempt.entity='attempts' AND attempt.id IN (${batch.map(() => '?').join(',')})
          AND json_extract(outcome.value,'$.isCorrect')=1
          AND json_extract(outcome.value,'$.state')='answered'`,
      )
      .all(...batch)) {
      if (typeof row.blank_id !== 'string') throw new Error('听写成功证据缺少挖空标识');
      blankIds.add(row.blank_id);
    }
  }
  for (const batch of batches([...sourceIds.review], 300)) {
    if (batch.length === 0) continue;
    for (const row of db
      .prepare(
        `SELECT DISTINCT json_extract(item.json,'$.blankId') AS blank_id
        FROM state_rows attempt
        JOIN state_rows card ON card.entity='reviewCards' AND card.id=attempt.card_id
        JOIN state_rows item ON item.entity='learningItems' AND item.id=card.learning_item_id
        WHERE attempt.entity='reviewAttempts' AND attempt.id IN (${batch.map(() => '?').join(',')})
          AND json_extract(attempt.json,'$.isCorrect')=1`,
      )
      .all(...batch)) {
      if (typeof row.blank_id !== 'string') throw new Error('复习成功证据缺少挖空标识');
      blankIds.add(row.blank_id);
    }
  }
  return blankIds;
}
