import type { JsonValue } from './common.js';

export type DomainErrorCode =
  | 'not_found'
  | 'validation_error'
  | 'conflict'
  | 'system_task'
  | 'derived_rebuilding'
  | 'already_submitted'
  | 'idempotency_conflict'
  | 'invalid_transition';

export interface DomainErrorDetails {
  entity?: string;
  entityId?: string;
  expectedVersion?: number;
  actualVersion?: number;
  field?: string;
  [key: string]: JsonValue | undefined;
}

export interface DomainErrorShape {
  code: DomainErrorCode;
  message: string;
  details: DomainErrorDetails;
}
