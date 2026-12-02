import type { DomainErrorCode, DomainErrorDetails } from '@listening/contracts';

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details: DomainErrorDetails;

  constructor(code: DomainErrorCode, message: string, details: DomainErrorDetails = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

export function notFound(entity: string, entityId: string): never {
  throw new DomainError('not_found', `${entity} was not found`, { entity, entityId });
}

export function invalid(message: string, details: DomainErrorDetails = {}): never {
  throw new DomainError('validation_error', message, details);
}

export function conflict(message: string, details: DomainErrorDetails = {}): never {
  throw new DomainError('conflict', message, details);
}

export function expectVersion(
  entity: string,
  entityId: string,
  expectedVersion: number,
  actualVersion: number,
): void {
  if (expectedVersion !== actualVersion) {
    throw new DomainError('conflict', `${entity} changed since it was read`, {
      entity,
      entityId,
      expectedVersion,
      actualVersion,
      currentVersion: actualVersion,
    });
  }
}
