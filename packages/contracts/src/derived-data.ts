/** Progress included when a read model is not ready yet. */
export interface DerivedRebuildProgress {
  progressPercent: number;
  processed: number;
  total: number;
}

export interface DerivedRebuildingErrorDetails extends DerivedRebuildProgress {
  name: string;
}

/**
 * HTTP 200 envelope for GET /stats, /errors, /error-groups and /error-groups/:id while their read
 * model rebuilds. `data` is null so no client can render it as an empty list or zero statistics;
 * the response is sent with Cache-Control: no-store.
 */
export interface DerivedRebuildingEnvelope {
  data: null;
  rebuilding: DerivedRebuildingErrorDetails & { message: string };
  requestId: string;
}

export interface DerivedRebuildTaskInput extends Record<string, unknown> {
  generation: string;
}

export interface DerivedRebuildTaskOutput {
  rebuilt: true;
}
