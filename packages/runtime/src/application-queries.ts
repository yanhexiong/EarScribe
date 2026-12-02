import type { Material, MaterialRevision, SessionCatalogEntry } from '@listening/contracts';
import { projectSessionCatalog } from '@listening/domain';
import type { Runtime } from './runtime.js';

/** Revision metadata lookup does not decode its segment or translation payloads. */
export function revisionMetadata(
  runtime: Runtime,
  revisionId: string,
): MaterialRevision | undefined {
  return runtime.store
    .read({ aggregate: 'revisions', ids: [revisionId], metadataOnly: true })
    .materialRevisions.find((revision) => revision.id === revisionId);
}

export function resolveExerciseVersionId(runtime: Runtime, id: string): string {
  const state = runtime.store.read({ aggregate: 'exercise', id });
  return (
    state.exerciseVersions.find((version) => version.id === id)?.id ??
    state.exerciseVersions
      .filter((version) => version.exerciseId === id)
      .sort((left, right) => right.versionNumber - left.versionNumber)[0]?.id ??
    id
  );
}

/** Import deduplication selects one source identity in SQLite, then loads its aggregate. */
export function importedMaterial(
  runtime: Runtime,
  source: string,
  sourceItemId: string,
): Material | undefined {
  return runtime.store.readTransaction(() => {
    const row = runtime.store.db
      .prepare(
        "SELECT id FROM state_rows WHERE entity='materials' AND learner_id=? AND json_extract(json,'$.source')=? AND json_extract(json,'$.sourceItemId')=? ORDER BY position,id LIMIT 1",
      )
      .get('local', source, sourceItemId);
    if (!row) return undefined;
    if (typeof row.id !== 'string') throw new Error('材料来源索引的标识格式无效');
    return runtime.store
      .read({ aggregate: 'material', id: row.id })
      .materials.find((material) => material.id === row.id);
  });
}

export function sessionCatalog(
  runtime: Runtime,
  options: { limit?: number; cursor?: string } = {},
): SessionCatalogEntry[] {
  return runtime.store.readTransaction(() => {
    const state = runtime.store.read({ aggregate: 'sessionList', learnerId: 'local', ...options });
    const counts = new Map<string, number>();
    for (let offset = 0; offset < state.sessions.length; offset += 400) {
      const ids = state.sessions.slice(offset, offset + 400).map((session) => session.id);
      const rows = runtime.store.db
        .prepare(
          `SELECT session_id,count(*) AS total FROM state_rows WHERE entity='attempts' AND session_id IN (${ids.map(() => '?').join(',')}) GROUP BY session_id`,
        )
        .all(...ids);
      for (const row of rows) {
        if (
          typeof row.session_id !== 'string' ||
          typeof row.total !== 'number' ||
          !Number.isSafeInteger(row.total) ||
          row.total < 0
        )
          throw new Error('会话作答计数格式无效');
        counts.set(row.session_id, row.total);
      }
    }
    return projectSessionCatalog(state, counts);
  });
}

/** Small material metadata is joined in batches without loading transcripts or attempts. */
export function materialMediaIds(
  runtime: Runtime,
  materialIds: readonly string[],
): Map<string, string | null> {
  const ids = [...new Set(materialIds)];
  const result = new Map<string, string | null>();
  return runtime.store.readTransaction(() => {
    for (let offset = 0; offset < ids.length; offset += 400) {
      const batch = ids.slice(offset, offset + 400);
      for (const row of runtime.store.db
        .prepare(
          `SELECT id,json_extract(json,'$.mediaId') AS media_id FROM state_rows WHERE entity='materials' AND id IN (${batch.map(() => '?').join(',')})`,
        )
        .all(...batch)) {
        if (
          typeof row.id !== 'string' ||
          (row.media_id !== null && typeof row.media_id !== 'string')
        )
          throw new Error('材料音频元数据格式无效');
        result.set(row.id, row.media_id);
      }
    }
    return result;
  });
}
