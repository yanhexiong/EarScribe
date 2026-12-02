import { batches } from './batches.js';
import type { SQLInputValue, StatementSync } from 'node:sqlite';
import { isJsonObject, parseJson } from './state-json.js';
import {
  parseStateRow,
  restoreFullState,
  type LoadedState,
  type NormalizedStateRow,
} from './state-codec.js';

type Prepare = (sql: string) => StatementSync;
type IndexedRelation =
  | 'material_id'
  | 'revision_id'
  | 'exercise_id'
  | 'exercise_version_id'
  | 'segment_id'
  | 'session_id'
  | 'attempt_id'
  | 'learning_item_id'
  | 'observation_id'
  | 'review_attempt_id'
  | 'card_id'
  | 'learner_id'
  | 'shelf_id'
  | 'parent_id';

const selectBatchSize = 400;

/** Shared indexed row selection and aggregate restoration for scoped storage reads. */
export class StateSelectionBuilder {
  private readonly selected = new Map<string, Map<string, NormalizedStateRow>>();

  constructor(
    private readonly metadataJson: string,
    private readonly arraysJson: string,
    private readonly prepare: Prepare,
  ) {}

  select(entity: string, sql: string, ...params: SQLInputValue[]): NormalizedStateRow[] {
    const rows = this.prepare(sql)
      .all(...params)
      .map((row) => parseStateRow(row, entity));
    const selected = this.selected.get(entity) ?? new Map<string, NormalizedStateRow>();
    for (const row of rows) selected.set(row.id, row);
    this.selected.set(entity, selected);
    return rows;
  }

  selectIds(entity: string, ids: Iterable<string>): void {
    for (const batch of batches([...new Set(ids)], selectBatchSize)) {
      if (batch.length === 0) continue;
      const placeholders = batch.map(() => '?').join(',');
      this.select(
        entity,
        `SELECT * FROM state_rows WHERE entity=? AND id IN (${placeholders})`,
        entity,
        ...batch,
      );
    }
  }

  selectRelations(entity: string, column: IndexedRelation, ids: Iterable<string>): void {
    for (const batch of batches([...new Set(ids)], selectBatchSize)) {
      if (batch.length === 0) continue;
      const placeholders = batch.map(() => '?').join(',');
      this.select(
        entity,
        `SELECT * FROM state_rows WHERE entity=? AND ${column} IN (${placeholders})`,
        entity,
        ...batch,
      );
    }
  }

  rows(): NormalizedStateRow[] {
    return [...this.selected.values()].flatMap((rows) => [...rows.values()].sort(compareRows));
  }

  entityRows(entity: string): NormalizedStateRow[] {
    return [...(this.selected.get(entity)?.values() ?? [])].sort(compareRows);
  }

  entityRow(entity: string, id: string): NormalizedStateRow | undefined {
    return this.selected.get(entity)?.get(id);
  }

  metadata(): Record<string, unknown> {
    const value = parseJson(this.metadataJson, '应用状态元数据');
    if (!isJsonObject(value)) throw new Error('数据库应用状态元数据格式无效');
    return value;
  }

  finish<State>(template: State, rootFound = true): LoadedState<State> {
    const rows = this.rows();
    const state = restoreFullState(this.metadataJson, this.arraysJson, rows, template);
    return {
      state,
      metadataJson: this.metadataJson,
      arraysJson: this.arraysJson,
      rows,
      rootFound,
    };
  }
}

function compareRows(left: NormalizedStateRow, right: NormalizedStateRow): number {
  return left.position - right.position || left.id.localeCompare(right.id);
}
