/** JSON values are used at every persistence and process boundary. */
export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export type EntityId = string;

export type IsoDateTime = string;

export type AnswerMap = Record<EntityId, string>;

export interface Learner {
  id: EntityId;
  timeZone: string;
  createdAt: IsoDateTime;
}

export interface Clock {
  now(): IsoDateTime;
}

export type IdKind =
  | 'shelf'
  | 'shelf_entry'
  | 'daily_plan'
  | 'daily_plan_task'
  | 'material'
  | 'material_revision'
  | 'segment'
  | 'exercise'
  | 'exercise_version'
  | 'blank'
  | 'session'
  | 'attempt'
  | 'attempt_correction'
  | 'learning_item'
  | 'error_observation'
  | 'error_analysis'
  | 'review_card'
  | 'review_attempt'
  | 'review_event'
  | 'idempotency_receipt';

export interface IdGenerator {
  next(kind: IdKind): EntityId;
}
