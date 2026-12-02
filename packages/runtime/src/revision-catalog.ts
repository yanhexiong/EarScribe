import { z } from 'zod';
import type { MaterialRevisionSummary } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import type { Runtime } from './runtime.js';

const summaries = z.array(
  z.object({
    id: z.string().min(1),
    revisionNumber: z.number().int().positive(),
    version: z.number().int().positive(),
    status: z.enum(['draft', 'needs_review', 'ready', 'archived']),
    parentRevisionId: z.string().nullable(),
    createdAt: z.string().min(1),
  }),
);

/** A version picker needs metadata, not every saved transcript and its sentence payloads. */
export function materialRevisionCatalog(
  runtime: Runtime,
  materialId: string,
): MaterialRevisionSummary[] {
  return runtime.store.readTransaction(() => {
    const material = runtime.store.db
      .prepare(
        "SELECT id FROM state_rows WHERE entity='materials' AND id=? AND json_extract(json,'$.archivedAt') IS NULL",
      )
      .get(materialId);
    if (!material)
      throw new DomainError('not_found', '材料不存在或已删除', { entityId: materialId });
    const rows = runtime.store.db
      .prepare(
        `
    SELECT id,
      json_extract(json,'$.revisionNumber') AS revisionNumber,
      json_extract(json,'$.version') AS version,
      json_extract(json,'$.status') AS status,
      json_extract(json,'$.parentRevisionId') AS parentRevisionId,
      json_extract(json,'$.createdAt') AS createdAt
    FROM state_rows WHERE entity='materialRevisions' AND material_id=?
    ORDER BY revisionNumber DESC,id
  `,
      )
      .all(materialId);
    const decoded = summaries.safeParse(rows);
    if (!decoded.success) throw new Error('材料版本目录数据格式无效。');
    return decoded.data;
  });
}
