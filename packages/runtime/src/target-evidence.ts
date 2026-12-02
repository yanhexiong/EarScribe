import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type LinguisticAnalyzerPort,
  type LinguisticTargetInput,
  type TargetEvidenceRequest,
  type TargetEvidenceSource,
  type TargetLinguisticEvidence,
} from '@listening/domain';
import { TargetEvidenceRepository, type DerivedDefinition } from '@listening/storage';
import { getTargetEvidenceAnalyzerVersion } from './target-evidence-version.mjs';
import { readTargetEvidenceInputs } from './target-evidence-inputs.js';

declare const __LISTENING_TARGET_EVIDENCE_ANALYZER_VERSION__: string | undefined;

export const TARGET_EVIDENCE_ANALYZER_VERSION =
  typeof __LISTENING_TARGET_EVIDENCE_ANALYZER_VERSION__ === 'undefined'
    ? getTargetEvidenceAnalyzerVersion()
    : __LISTENING_TARGET_EVIDENCE_ANALYZER_VERSION__;

export function createSqliteTargetEvidenceSource(
  db: DatabaseSync,
  analyzer: LinguisticAnalyzerPort,
  analyzerVersion = TARGET_EVIDENCE_ANALYZER_VERSION,
): TargetEvidenceSource {
  const repository = new TargetEvidenceRepository(db);
  return {
    getMany(requests) {
      const keys = requests.map((request) => ({
        blankId: request.blankId,
        signature: targetEvidenceSignature(request),
      }));
      const requestById = new Map(requests.map((request) => [request.blankId, request]));
      return repository.getMany(keys, analyzerVersion, decodeTargetEvidence, (missing) => {
        const evidence = new Map<string, TargetLinguisticEvidence>();
        const computedBySignature = new Map<string, TargetLinguisticEvidence>();
        const missingByContext = new Map<
          string,
          Array<{ blankId: string; request: TargetEvidenceRequest; signature: string }>
        >();
        for (const key of missing) {
          const request = requestById.get(key.blankId);
          if (!request) throw new Error(`挖空目标输入缺失：${key.blankId}`);
          const batch = missingByContext.get(request.contextText) ?? [];
          batch.push({ blankId: key.blankId, request, signature: key.signature });
          missingByContext.set(request.contextText, batch);
        }
        for (const contextRequests of missingByContext.values()) {
          for (const { blankId, request, signature } of contextRequests) {
            let target = computedBySignature.get(signature);
            if (!target) {
              target = inspectTarget(analyzer, request);
              computedBySignature.set(signature, target);
            }
            evidence.set(blankId, target);
          }
        }
        return evidence;
      });
    },
  };
}

export function createTargetEvidenceDefinition(
  analyzer: LinguisticAnalyzerPort,
): DerivedDefinition {
  return {
    name: 'target_evidence',
    version: TARGET_EVIDENCE_ANALYZER_VERSION,
    dependencies: ['blanks', 'segments'],
    clear(db) {
      requireTransaction(db);
      new TargetEvidenceRepository(db).clear();
    },
    apply(db, changes) {
      requireTransaction(db);
      const deletedBlankIds: string[] = [];
      for (const change of changes) {
        if (change.previous && change.current === null && change.previous.entity === 'blanks')
          deletedBlankIds.push(change.previous.id);
      }
      if (deletedBlankIds.length > 0) new TargetEvidenceRepository(db).deleteMany(deletedBlankIds);
    },
    rebuildBatch(db, cursor, limit) {
      requireTransaction(db);
      const rows = db
        .prepare(`SELECT id FROM state_rows WHERE entity='blanks' AND id>? ORDER BY id LIMIT ?`)
        .all(cursor ?? '', limit);
      const blankIds = rows.map((row) => {
        if (!isRecord(row) || typeof row.id !== 'string')
          throw new Error('目标证据重建挖空标识无效');
        return row.id;
      });
      if (blankIds.length > 0) {
        const requests = readTargetEvidenceInputs(db, blankIds).map(({ request }) => request);
        createSqliteTargetEvidenceSource(db, analyzer).getMany(requests);
      }
      const totalRow = db
        .prepare("SELECT count(*) AS total FROM state_rows WHERE entity='blanks'")
        .get();
      if (!isRecord(totalRow) || typeof totalRow.total !== 'number')
        throw new Error('目标证据重建总数无效');
      return {
        cursor: blankIds.at(-1) ?? cursor,
        processed: blankIds.length,
        total: totalRow.total,
        done: blankIds.length < limit,
      };
    },
  };
}

function requireTransaction(db: DatabaseSync): void {
  if (!db.isTransaction) throw new Error('目标证据必须在SQLite事务中维护');
}

function targetEvidenceSignature(request: TargetEvidenceRequest): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.contextText,
        request.targetStartOffset,
        request.targetEndOffset,
        request.expectedAnswer,
        request.partOfSpeechHint ?? null,
      ]),
    )
    .digest('hex');
}

function inspectTarget(
  analyzer: LinguisticAnalyzerPort,
  request: TargetEvidenceRequest,
): TargetLinguisticEvidence {
  if (analyzer.inspectTarget) return analyzer.inspectTarget(asLinguisticTarget(request));
  const result = analyzer.inspect({
    ...asLinguisticTarget(request),
    submittedAnswer: request.expectedAnswer,
  });
  return {
    expectedTokens: result.expectedTokens,
    partOfSpeech: result.partOfSpeech,
    posEvidence: result.posEvidence,
    lemma: result.lemma,
    expectedNounSingular: result.expectedNounSingular,
    expectedVerbInfinitive: result.expectedVerbInfinitive,
    expectedAdjectiveBase: result.expectedAdjectiveBase,
    expectedLooksLikeKnownWord: result.expectedLooksLikeKnownWord,
  };
}

function asLinguisticTarget(request: TargetEvidenceRequest): LinguisticTargetInput {
  return {
    contextText: request.contextText,
    targetStartOffset: request.targetStartOffset,
    targetEndOffset: request.targetEndOffset,
    expectedAnswer: request.expectedAnswer,
    partOfSpeechHint: request.partOfSpeechHint,
  };
}

function decodeTargetEvidence(value: unknown): TargetLinguisticEvidence {
  if (
    !isRecord(value) ||
    !isStringArray(value.expectedTokens) ||
    !isStringArray(value.posEvidence) ||
    !isPartOfSpeech(value.partOfSpeech) ||
    !isNullableString(value.lemma) ||
    !isNullableString(value.expectedNounSingular) ||
    !isNullableString(value.expectedVerbInfinitive) ||
    !isNullableString(value.expectedAdjectiveBase) ||
    !isNullableBoolean(value.expectedLooksLikeKnownWord)
  )
    throw new Error('缓存的挖空目标证据格式无效');
  return {
    expectedTokens: value.expectedTokens,
    partOfSpeech: value.partOfSpeech,
    posEvidence: value.posEvidence,
    lemma: value.lemma,
    expectedNounSingular: value.expectedNounSingular,
    expectedVerbInfinitive: value.expectedVerbInfinitive,
    expectedAdjectiveBase: value.expectedAdjectiveBase,
    expectedLooksLikeKnownWord: value.expectedLooksLikeKnownWord,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item): item is string => typeof item === 'string');
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean';
}

function isPartOfSpeech(value: unknown): value is TargetLinguisticEvidence['partOfSpeech'] {
  return (
    value === 'noun' ||
    value === 'verb' ||
    value === 'adjective' ||
    value === 'adverb' ||
    value === 'other' ||
    value === 'unknown'
  );
}
