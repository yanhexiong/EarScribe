import type { DatabaseSync } from 'node:sqlite';
import { contextKey, normalizeLexicalKey } from '@listening/domain';
import { batches } from './batches.js';
import type { SuccessSourceIds } from './source-references.js';
import { readDictationSources, readReviewSources } from './source-readers.js';
import { readStoredTargets } from './targets.js';

export function clearSuccesses(db: DatabaseSync): void {
  db.prepare('DELETE FROM history_successes').run();
}

export function refreshSuccesses(
  db: DatabaseSync,
  sourceIds: SuccessSourceIds,
  clearOldRows = true,
): void {
  if (clearOldRows) {
    const remove = db.prepare('DELETE FROM history_successes WHERE source=? AND source_id=?');
    for (const id of sourceIds.dictation) remove.run('dictation', id);
    for (const id of sourceIds.review) remove.run('review', id);
  }

  const insert = db.prepare(
    `INSERT INTO history_successes(
      source,source_id,blank_id,learner_id,kind,key,observed_at,context_key,
      segment_id,version_id,revision_id,item_id,card_id
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );

  const dictationSources = readDictationSources(db, [...sourceIds.dictation]);
  const correctBlankIds = new Set(
    dictationSources.flatMap((source) =>
      source.outcomes
        .filter((outcome) => outcome.answeredCorrectly)
        .map((outcome) => outcome.blankId),
    ),
  );
  const reviewSources = readReviewSources(db, [...sourceIds.review]);
  const reviewBlankIds = reviewSources.map((source) => source.blankId);
  const targets = new Map(
    readStoredTargets(db, [...new Set([...correctBlankIds, ...reviewBlankIds])]).map((target) => [
      target.blankId,
      target,
    ]),
  );

  for (const source of dictationSources) {
    for (const outcome of source.outcomes) {
      if (!outcome.answeredCorrectly) continue;
      const target = targets.get(outcome.blankId);
      if (!target || target.startOffset === null || target.endOffset === null) continue;
      const successContext = contextKey({
        materialId: source.materialId,
        segmentId: source.segmentId,
        blankStartOffset: target.startOffset,
        blankEndOffset: target.endOffset,
      });
      writeSuccess(insert, {
        source: 'dictation',
        sourceId: source.id,
        blankId: target.blankId,
        learnerId: source.learnerId,
        kind: 'lexical_item',
        key: target.lexicalKey,
        observedAt: source.observedAt,
        contextKey: successContext,
        segmentId: source.segmentId,
        versionId: source.versionId,
        revisionId: source.revisionId,
        itemId: null,
        cardId: null,
      });
      if (target.formTag)
        writeSuccess(insert, {
          source: 'dictation',
          sourceId: source.id,
          blankId: target.blankId,
          learnerId: source.learnerId,
          kind: 'error_form',
          key: target.formTag,
          observedAt: source.observedAt,
          contextKey: successContext,
          segmentId: source.segmentId,
          versionId: source.versionId,
          revisionId: source.revisionId,
          itemId: null,
          cardId: null,
        });
    }
  }

  for (const source of reviewSources) {
    const target = targets.get(source.blankId);
    if (!target) continue;
    writeSuccess(insert, {
      source: 'review',
      sourceId: source.id,
      blankId: source.blankId,
      learnerId: source.learnerId,
      kind: 'lexical_item',
      key: normalizeLexicalKey(source.lexicalKey),
      observedAt: source.observedAt,
      contextKey: target.contextKey,
      segmentId: source.segmentId,
      versionId: source.versionId,
      revisionId: source.revisionId,
      itemId: source.itemId,
      cardId: source.cardId,
    });
    if (target.formTag)
      writeSuccess(insert, {
        source: 'review',
        sourceId: source.id,
        blankId: source.blankId,
        learnerId: source.learnerId,
        kind: 'error_form',
        key: target.formTag,
        observedAt: source.observedAt,
        contextKey: target.contextKey,
        segmentId: source.segmentId,
        versionId: source.versionId,
        revisionId: source.revisionId,
        itemId: source.itemId,
        cardId: source.cardId,
      });
  }
}

export function sourcesForTargets(db: DatabaseSync, blankIds: readonly string[]): SuccessSourceIds {
  const result: SuccessSourceIds = { dictation: new Set(), review: new Set() };
  for (const batch of batches(blankIds, 300)) {
    if (batch.length === 0) continue;
    const values = batch.map(() => '?').join(',');
    for (const row of db
      .prepare(
        `SELECT DISTINCT source,source_id FROM history_successes WHERE blank_id IN (${values})`,
      )
      .all(...batch)) {
      if (row.source === 'dictation' && typeof row.source_id === 'string')
        result.dictation.add(row.source_id);
      else if (row.source === 'review' && typeof row.source_id === 'string')
        result.review.add(row.source_id);
      else throw new Error('成功证据来源格式无效');
    }
  }
  return result;
}

export function sourcesForRelatedIds(
  db: DatabaseSync,
  column: 'segment_id' | 'version_id' | 'revision_id' | 'item_id' | 'card_id',
  ids: readonly string[],
): SuccessSourceIds {
  const result: SuccessSourceIds = { dictation: new Set(), review: new Set() };
  const sourceIndex = new Map<string, Set<string>>([
    ['dictation', result.dictation],
    ['review', result.review],
  ]);
  for (const batch of batches(ids, 300)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    for (const row of db
      .prepare(
        `SELECT DISTINCT source,source_id FROM history_successes WHERE ${column} IN (${placeholders})`,
      )
      .all(...batch)) {
      if (typeof row.source !== 'string' || typeof row.source_id !== 'string')
        throw new Error('关联成功证据来源格式无效');
      const idsForSource = sourceIndex.get(row.source);
      if (!idsForSource) throw new Error('关联成功证据来源类型无效');
      idsForSource.add(row.source_id);
    }
  }
  return result;
}

export function mergeSourceIds(target: SuccessSourceIds, source: SuccessSourceIds): void {
  for (const id of source.dictation) target.dictation.add(id);
  for (const id of source.review) target.review.add(id);
}

function writeSuccess(
  insert: ReturnType<DatabaseSync['prepare']>,
  success: {
    source: 'dictation' | 'review';
    sourceId: string;
    blankId: string;
    learnerId: string;
    kind: 'lexical_item' | 'error_form';
    key: string;
    observedAt: string;
    contextKey: string | null;
    segmentId: string;
    versionId: string;
    revisionId: string;
    itemId: string | null;
    cardId: string | null;
  },
): void {
  insert.run(
    success.source,
    success.sourceId,
    success.blankId,
    success.learnerId,
    success.kind,
    success.key,
    success.observedAt,
    success.contextKey,
    success.segmentId,
    success.versionId,
    success.revisionId,
    success.itemId,
    success.cardId,
  );
}
