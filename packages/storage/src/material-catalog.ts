import type { StatementSync } from 'node:sqlite';
import type {
  ExerciseStatus,
  Material,
  MaterialCatalogExercise,
  MaterialCatalogExerciseVersion,
  MaterialCatalogReadModel,
  MaterialCatalogRevision,
  MaterialCatalogSegment,
  MaterialUse,
  RevisionStatus,
} from '@listening/contracts';
import { isJsonObject, parseJson } from './state-json.js';

type Prepare = (sql: string) => StatementSync;

export function readMaterialCatalog(prepare: Prepare): MaterialCatalogReadModel {
  const materials = prepare(
    "SELECT id,json FROM state_rows WHERE entity='materials' ORDER BY position",
  )
    .all()
    .map(decodeMaterialRow);
  const currentRevisionIds = uniqueIds(materials.map((material) => material.currentRevisionId));
  const revisions = readRevisions(prepare, currentRevisionIds);
  const segments = readSegments(prepare, currentRevisionIds);
  const materialIds = uniqueIds(materials.map((material) => material.id));
  const exercises = readExercises(prepare, materialIds);
  const exerciseIds = uniqueIds(exercises.map((exercise) => exercise.id));
  const exerciseVersions = readExerciseVersions(prepare, exerciseIds);
  return { materials, revisions, segments, exercises, exerciseVersions };
}

function readRevisions(prepare: Prepare, ids: readonly string[]): MaterialCatalogRevision[] {
  return readBatches(ids, (batch) => {
    const placeholders = batch.map(() => '?').join(',');
    const rows = prepare(
      `SELECT id,json_extract(json,'$.status') AS status FROM state_rows
       WHERE entity='materialRevisions' AND id IN (${placeholders})`,
    ).all(...batch);
    return rows.map(decodeRevisionRow);
  });
}

function readSegments(prepare: Prepare, revisionIds: readonly string[]): MaterialCatalogSegment[] {
  return readBatches(revisionIds, (batch) => {
    const placeholders = batch.map(() => '?').join(',');
    const rows = prepare(
      `SELECT id,revision_id AS revisionId,ordinal,
        json_extract(json,'$.text') AS text,
        json_type(json,'$.timeStartMs') AS timeStartType,
        json_extract(json,'$.timeStartMs') AS timeStartMs,
        json_type(json,'$.timeEndMs') AS timeEndType,
        json_extract(json,'$.timeEndMs') AS timeEndMs,
        json_extract(json,'$.alignmentStatus') AS alignmentStatus,
        json -> '$.excludedFromExercises' AS excludedJson,
        json -> '$.metadata' AS metadataJson
       FROM state_rows
       WHERE entity='segments' AND revision_id IN (${placeholders})
       ORDER BY revision_id,position`,
    ).all(...batch);
    return rows.map(decodeSegmentRow);
  });
}

function readExercises(
  prepare: Prepare,
  materialIds: readonly string[],
): MaterialCatalogExercise[] {
  return readBatches(materialIds, (batch) => {
    const placeholders = batch.map(() => '?').join(',');
    const rows = prepare(
      `SELECT id,material_id AS materialId,json -> '$.archivedAt' AS archivedJson
       FROM state_rows WHERE entity='exercises' AND material_id IN (${placeholders})
       ORDER BY position`,
    ).all(...batch);
    return rows.map(decodeExerciseRow);
  });
}

function readExerciseVersions(
  prepare: Prepare,
  exerciseIds: readonly string[],
): MaterialCatalogExerciseVersion[] {
  return readBatches(exerciseIds, (batch) => {
    const placeholders = batch.map(() => '?').join(',');
    const rows = prepare(
      `SELECT exercise_id AS exerciseId,revision_id AS materialRevisionId,
        json_extract(json,'$.status') AS status
       FROM state_rows WHERE entity='exerciseVersions' AND exercise_id IN (${placeholders})
       ORDER BY position`,
    ).all(...batch);
    return rows.map(decodeExerciseVersionRow);
  });
}

function decodeMaterialRow(value: unknown): Material {
  const row = requireRow(value, '材料目录材料行');
  const id = requireString(row.id, '材料目录材料 ID');
  const json = requireString(row.json, '材料目录材料 JSON');
  const material = requireRow(parseJson(json, `材料 ${id}`), `材料 ${id}`);
  if (material.id !== id) throw new Error(`材料目录主键与内容不一致：${id}`);
  return {
    id: requireString(material.id, `材料 ${id} ID`),
    learnerId: requireString(material.learnerId, `材料 ${id} learnerId`),
    title: requireString(material.title, `材料 ${id} title`),
    source: requireString(material.source, `材料 ${id} source`),
    sourceItemId: nullableString(material.sourceItemId, `材料 ${id} sourceItemId`),
    sourceUrl: nullableString(material.sourceUrl, `材料 ${id} sourceUrl`),
    series: nullableString(material.series, `材料 ${id} series`),
    chapter: nullableString(material.chapter, `材料 ${id} chapter`),
    narrator: nullableString(material.narrator, `材料 ${id} narrator`),
    language: requireString(material.language, `材料 ${id} language`),
    difficulty: nullableString(material.difficulty, `材料 ${id} difficulty`),
    intendedUse: requireMaterialUse(material.intendedUse, `材料 ${id} intendedUse`),
    mediaId: nullableString(material.mediaId, `材料 ${id} mediaId`),
    durationMs: nullableFiniteNumber(material.durationMs, `材料 ${id} durationMs`),
    currentRevisionId: nullableString(material.currentRevisionId, `材料 ${id} currentRevisionId`),
    createdAt: requireString(material.createdAt, `材料 ${id} createdAt`),
    updatedAt: requireString(material.updatedAt, `材料 ${id} updatedAt`),
    archivedAt: nullableString(material.archivedAt, `材料 ${id} archivedAt`),
  };
}

function decodeRevisionRow(value: unknown): MaterialCatalogRevision {
  const row = requireRow(value, '材料目录修订行');
  return {
    id: requireString(row.id, '材料目录修订 ID'),
    status: requireRevisionStatus(row.status),
  };
}

function decodeSegmentRow(value: unknown): MaterialCatalogSegment {
  const row = requireRow(value, '材料目录句子行');
  const excludedFromExercises = optionalJsonValue(row.excludedJson, '句子 excludedFromExercises');
  const metadata = optionalJsonValue(row.metadataJson, '句子 metadata');
  return {
    id: requireString(row.id, '材料目录句子 ID'),
    revisionId: requireString(row.revisionId, '材料目录句子 revisionId'),
    ordinal: requireInteger(row.ordinal, '材料目录句子 ordinal'),
    text: requireString(row.text, '材料目录句子 text'),
    timeStartMs: nullableTimedNumber(row.timeStartType, row.timeStartMs),
    timeEndMs: nullableTimedNumber(row.timeEndType, row.timeEndMs),
    alignmentStatus: requireString(row.alignmentStatus, '材料目录句子 alignmentStatus'),
    excludedFromExercises: decodeBoolean(excludedFromExercises, '句子 excludedFromExercises'),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function decodeExerciseRow(value: unknown): MaterialCatalogExercise {
  const row = requireRow(value, '材料目录练习行');
  return {
    id: requireString(row.id, '材料目录练习 ID'),
    materialId: requireString(row.materialId, '材料目录练习 materialId'),
    archivedAt: nullableString(
      optionalJsonValue(row.archivedJson, '练习 archivedAt') ?? null,
      '练习 archivedAt',
    ),
  };
}

function decodeExerciseVersionRow(value: unknown): MaterialCatalogExerciseVersion {
  const row = requireRow(value, '材料目录练习版本行');
  return {
    exerciseId: requireString(row.exerciseId, '材料目录练习版本 exerciseId'),
    materialRevisionId: requireString(
      row.materialRevisionId,
      '材料目录练习版本 materialRevisionId',
    ),
    status: requireExerciseStatus(row.status),
  };
}

function readBatches<T>(ids: readonly string[], read: (batch: readonly string[]) => T[]): T[] {
  const result: T[] = [];
  for (let offset = 0; offset < ids.length; offset += 400)
    result.push(...read(ids.slice(offset, offset + 400)));
  return result;
}

function uniqueIds(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

function requireRow(value: unknown, label: string): Record<string, unknown> {
  if (!isJsonObject(value)) throw new Error(`${label}格式无效`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是文字`);
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  return requireString(value, label);
}

function nullableFiniteNumber(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`${label}必须是有限数字或 null`);
  return value;
}

function nullableTimedNumber(type: unknown, value: unknown): number | null {
  if (type === null || type === undefined || type === 'null') return null;
  if (
    (type === 'integer' || type === 'real') &&
    typeof value === 'number' &&
    Number.isFinite(value)
  )
    return value;
  throw new Error('材料目录句子时间必须是有限数字或 null');
}

function optionalJsonValue(value: unknown, label: string): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${label}的 JSON 投影无效`);
  return parseJson(value, label);
}

function decodeBoolean(value: unknown, label: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new Error(`${label}必须是布尔值`);
  return value;
}

function requireInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new Error(`${label}必须是整数`);
  return value;
}

function requireMaterialUse(value: unknown, label: string): MaterialUse {
  if (
    value === 'personal' ||
    value === 'public_domain' ||
    value === 'licensed' ||
    value === 'unknown'
  )
    return value;
  throw new Error(`${label}无效`);
}

function requireRevisionStatus(value: unknown): RevisionStatus {
  if (value === 'draft' || value === 'needs_review' || value === 'ready' || value === 'archived')
    return value;
  throw new Error('材料目录修订 status 无效');
}

function requireExerciseStatus(value: unknown): ExerciseStatus {
  if (value === 'draft' || value === 'needs_review' || value === 'ready' || value === 'archived')
    return value;
  throw new Error('材料目录练习版本 status 无效');
}
