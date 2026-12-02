import type { SqliteStore } from '@listening/storage';

export function isHeavyLocalJob(job: { type: string; input: Record<string, unknown> }): boolean {
  return (
    job.type === 'local_transcribe' || (job.type === 'subtitle_ocr' && job.input.engine !== 'api')
  );
}

/** Filter only live job rows; checkpoints and learning history never enter this query. */
export function hasRunningLocalInference<State>(store: SqliteStore<State>, now: string): boolean {
  const row = store.db
    .prepare(
      `SELECT COUNT(*) AS count FROM records
    WHERE collection='jobs' AND status='running' AND lease_until>?
      AND (json_extract(json,'$.type')='local_transcribe'
        OR (json_extract(json,'$.type')='subtitle_ocr'
          AND COALESCE(json_extract(json,'$.input.engine'),'local_bilingual')!='api'))`,
    )
    .get(now);
  if (!row || typeof row.count !== 'number') throw new Error('本地识别任务状态无法读取');
  return row.count > 0;
}

/** Includes eligible local inference jobs waiting behind the current worker task. */
export function hasPendingLocalInference<State>(store: SqliteStore<State>, now: string): boolean {
  const row = store.db
    .prepare(
      `SELECT COUNT(*) AS count FROM records
    WHERE collection='jobs'
      AND ((status='running' AND lease_until>?)
        OR (status='queued' AND (next_run_at IS NULL OR next_run_at<=?)))
      AND (json_extract(json,'$.type')='local_transcribe'
        OR (json_extract(json,'$.type')='subtitle_ocr'
          AND COALESCE(json_extract(json,'$.input.engine'),'local_bilingual')!='api'))`,
    )
    .get(now, now);
  if (!row || typeof row.count !== 'number') throw new Error('本地识别任务状态无法读取');
  return row.count > 0;
}
