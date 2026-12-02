import type { EntityId, IsoDateTime } from './common.js';
import type {
  ErrorGroupKind,
  ErrorFormTag,
  LearningCauseTag,
  ObservationSource,
  SessionStatus,
} from './learning.js';
import type { IdempotencyReceipt, StateScope } from './state.js';

/** Identifies a receipt lookup that must remain in the same transaction as its write. */
export type ReceiptQuery = Pick<IdempotencyReceipt, 'operation' | 'submissionId'>;

/**
 * Purpose-specific selectors for state reads and writes. Each query loads only the
 * aggregate graph needed by the caller; full snapshots have a separate storage API.
 */
export type StateQuery =
  | StateScope
  | { aggregate: 'creation'; learnerId: EntityId }
  | {
      aggregate: 'exercise';
      id: EntityId;
      includeSessions?: boolean;
      includeRevisionBody?: boolean;
      includeCollectionAssignments?: boolean;
      targetRevisionIds?: readonly EntityId[];
    }
  | {
      aggregate: 'sessionList';
      learnerId: EntityId;
      limit?: number;
      cursor?: string;
      statuses?: readonly SessionStatus[];
    }
  | {
      aggregate: 'revisions';
      ids: readonly EntityId[];
      includeMaterial?: boolean;
      metadataOnly?: boolean;
      includeCollectionAssignments?: boolean;
    }
  | {
      aggregate: 'sessionSubmission';
      id: EntityId;
      learnerId: EntityId;
      includeHistory?: boolean;
      receipt?: ReceiptQuery;
    }
  | {
      aggregate: 'attempt';
      id: EntityId;
      learnerId: EntityId;
      receipt?: ReceiptQuery;
    }
  | { aggregate: 'observation'; id: EntityId; learnerId: EntityId }
  | {
      aggregate: 'learningItem';
      id: EntityId;
      learnerId: EntityId;
    }
  | { aggregate: 'learningItems'; learnerId: EntityId }
  | {
      aggregate: 'learningItemByTarget';
      learnerId: EntityId;
      exerciseVersionId: EntityId;
      blankId: EntityId;
    }
  | {
      aggregate: 'reviewCard';
      id: EntityId;
      learnerId: EntityId;
      receipt?: ReceiptQuery;
      includeLearnerHistory?: boolean;
    }
  | {
      aggregate: 'reviewAttempt';
      id: EntityId;
      learnerId: EntityId;
      receipt?: ReceiptQuery;
    }
  | {
      aggregate: 'history';
      learnerId: EntityId;
      view?: 'groups' | 'errors';
      includeHistory?: boolean;
      kind?: ErrorGroupKind;
      key?: string;
      includeInvalidated?: boolean;
      includeDeleted?: boolean;
      attemptId?: EntityId;
      lexicalKey?: string;
      formTag?: ErrorFormTag;
      causeTag?: LearningCauseTag;
      source?: ObservationSource;
      from?: IsoDateTime;
      to?: IsoDateTime;
      cursor?: string;
      limit?: number;
    }
  | {
      aggregate: 'dueReviews';
      learnerId: EntityId;
      now: IsoDateTime;
      limit: number;
      cardIds?: readonly EntityId[];
    }
  | { aggregate: 'materialDeletion'; learnerId: EntityId; materialId: EntityId }
  | {
      aggregate: 'reviewBatch';
      learnerId: EntityId;
      cardIds: readonly EntityId[];
    }
  | {
      aggregate: 'statistics';
      learnerId: EntityId;
      from?: IsoDateTime;
      to?: IsoDateTime;
      now: IsoDateTime;
    }
  | {
      aggregate: 'library';
      learnerId: EntityId;
      view: 'shelves' | 'materialOptions' | 'settings';
      shelfIds?: readonly EntityId[];
    }
  | {
      aggregate: 'library';
      learnerId: EntityId;
      view: 'shelf';
      shelfId: EntityId;
      materialRevisionId?: EntityId;
      materialId?: EntityId;
      exerciseVersionId?: EntityId;
    }
  | {
      aggregate: 'library';
      learnerId: EntityId;
      view: 'today' | 'generateToday';
      now: IsoDateTime;
      includeReviews?: boolean;
    }
  | {
      aggregate: 'library';
      learnerId: EntityId;
      view: 'studyTarget';
      shelfId: EntityId;
      entryId: EntityId;
    };
