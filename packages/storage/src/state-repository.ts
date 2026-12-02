import type { StateQuery } from '@listening/contracts';
import type { StatementSync } from 'node:sqlite';
import {
  encodeState,
  parseStateRow,
  restoreFullStateRows,
  restoreFullState,
  type LoadedState,
  type NormalizedStateRow,
} from './state-codec.js';
import { loadStateForScope } from './state-scope.js';
import { isJsonObject, isStateData, parseJson } from './state-json.js';
import type { StateRowChange } from './derived-registry.js';

type Prepare = (sql: string) => StatementSync;
const columns = [
  'entity',
  'id',
  'position',
  'material_id',
  'revision_id',
  'exercise_id',
  'exercise_version_id',
  'segment_id',
  'session_id',
  'attempt_id',
  'learning_item_id',
  'observation_id',
  'review_attempt_id',
  'card_id',
  'learner_id',
  'shelf_id',
  'parent_id',
  'ordinal',
  'json',
] as const satisfies readonly (keyof NormalizedStateRow)[];
const insert = `INSERT INTO state_rows(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`;
const upsert = `${insert}
  ON CONFLICT(entity,id) DO UPDATE SET ${columns
    .slice(2)
    .map((column) => `${column}=excluded.${column}`)
    .join(',')}`;
const rowKey = (row: NormalizedStateRow) => JSON.stringify([row.entity, row.id]);

/** Persists only the entities actually loaded by a unit of work. */
export class StateRepository<State> {
  constructor(
    private readonly template: State,
    private readonly prepare: Prepare,
  ) {}

  /** Materializes a validated snapshot without decoding task-independent SQL indexes. */
  loadFullSnapshot(): State {
    const metadata = this.metadata();
    try {
      const statement = this.prepare('SELECT entity,id,position,json FROM state_rows NOT INDEXED');
      statement.setReturnArrays(true);
      const result = statement.all();
      const rows = result.map((row: unknown) => {
        if (!Array.isArray(row)) throw new Error('数据库完整快照实体行格式无效');
        return row;
      });
      return restoreFullStateRows(metadata.json, metadata.arrays_json, rows, this.template);
    } catch (error) {
      const invalid = this.prepare(
        'SELECT entity,id FROM state_rows WHERE json_valid(json)=0 ORDER BY entity,id LIMIT 1',
      ).get();
      if (
        isJsonObject(invalid) &&
        typeof invalid.entity === 'string' &&
        typeof invalid.id === 'string'
      )
        throw new Error(`数据库完整快照包含无效 JSON：state.${invalid.entity}/${invalid.id}`, {
          cause: error,
        });
      throw error;
    }
  }

  load(scope?: StateQuery): LoadedState<State> {
    if (scope) return loadStateForScope(this.template, scope, this.prepare);
    const metadata = this.metadata();
    const rows = this.prepare('SELECT * FROM state_rows ORDER BY position,id')
      .all()
      .map((value) => {
        if (!isJsonObject(value) || typeof value.entity !== 'string')
          throw new Error('数据库实体行缺少集合名称');
        return parseStateRow(value, value.entity);
      });
    return {
      state: restoreFullState(metadata.json, metadata.arrays_json, rows, this.template),
      metadataJson: metadata.json,
      arraysJson: metadata.arrays_json,
      rows,
      rootFound: true,
    };
  }

  save(before: LoadedState<State>, state: State, scope?: StateQuery): StateRowChange[] {
    if (!isStateData(state, this.template)) throw new Error('应用状态不符合当前数据格式');
    const after = encodeState(state);
    if (scope) {
      const oldArrays = arrayDirectory(before.arraysJson);
      const newArrays = new Set(arrayDirectory(after.arraysJson));
      if (oldArrays.some((entity) => !newArrays.has(entity)))
        throw new Error('聚合事务不能删除全局集合，请通过完整事务更改数据结构');
      if (!before.rootFound && (after.rows.length || after.metadataJson !== before.metadataJson))
        throw new Error('不能向不存在的聚合写入数据');
    }
    const oldRows = new Map(before.rows.map((row) => [rowKey(row), row]));
    const newRows = new Map(after.rows.map((row) => [rowKey(row), row]));
    const changes: StateRowChange[] = [];
    // A partial projection never makes an unselected row a deletion candidate.
    for (const [key, old] of oldRows) {
      if (!newRows.has(key)) {
        this.prepare('DELETE FROM state_rows WHERE entity=? AND id=?').run(old.entity, old.id);
        changes.push({ previous: old, current: null });
      }
    }
    const appendPositions = new Map<string, number>();
    for (const [key, encoded] of newRows) {
      const old = oldRows.get(key);
      // Scope arrays are selected entity sets. Existing global positions remain stable;
      // new entities append, while business order is explicit (e.g. Segment.ordinal).
      if (scope && old && old.json === encoded.json) continue;
      const row = scope
        ? {
            ...encoded,
            position: old?.position ?? this.nextPosition(encoded.entity, appendPositions),
          }
        : encoded;
      if (old && columns.every((column) => old[column] === row[column])) continue;
      // A new ID must not overwrite a row outside this projection.
      this.prepare(old ? upsert : insert).run(...columns.map((column) => row[column]));
      changes.push(old ? { previous: old, current: row } : { previous: null, current: row });
    }
    if (before.metadataJson !== after.metadataJson || before.arraysJson !== after.arraysJson)
      this.prepare('UPDATE state_meta SET json=?,arrays_json=? WHERE id=1').run(
        after.metadataJson,
        after.arraysJson,
      );
    return changes;
  }

  replace(state: State): void {
    if (!isStateData(state, this.template)) throw new Error('恢复的应用状态不符合当前数据格式');
    const encoded = encodeState(state);
    this.prepare('DELETE FROM state_rows').run();
    this.prepare('UPDATE state_meta SET json=?,arrays_json=? WHERE id=1').run(
      encoded.metadataJson,
      encoded.arraysJson,
    );
    for (const row of encoded.rows)
      this.prepare(upsert).run(...columns.map((column) => row[column]));
  }

  private metadata(): { json: string; arrays_json: string } {
    const row = this.prepare('SELECT json,arrays_json FROM state_meta WHERE id=1').get();
    if (!isJsonObject(row) || typeof row.json !== 'string' || typeof row.arrays_json !== 'string')
      throw new Error('数据库应用状态元数据无效');
    return { json: row.json, arrays_json: row.arrays_json };
  }

  private nextPosition(entity: string, cache: Map<string, number>): number {
    let next = cache.get(entity);
    if (next === undefined) {
      const row = this.prepare(
        'SELECT COALESCE(MAX(position),-1) AS position FROM state_rows WHERE entity=?',
      ).get(entity);
      if (
        !isJsonObject(row) ||
        typeof row.position !== 'number' ||
        !Number.isSafeInteger(row.position)
      )
        throw new Error('数据库实体顺序无效');
      next = row.position + 1;
    }
    cache.set(entity, next + 1);
    return next;
  }
}

function arrayDirectory(json: string): string[] {
  const value = parseJson(json, '应用状态数组目录');
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string'))
    throw new Error('应用状态数组目录无效');
  return value;
}
