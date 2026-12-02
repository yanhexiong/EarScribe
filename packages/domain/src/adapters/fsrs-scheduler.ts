import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card,
  type CardInput,
  type Grade,
} from 'ts-fsrs';
import type {
  JsonObject,
  ReviewRating,
  SchedulableReviewCardStatus,
  SchedulerPort,
  SchedulerReviewInput,
  SchedulerState,
} from '@listening/contracts';
import { invalid } from '../errors.js';

const adapterVersion = 'ts-fsrs@5.4.2';
const scheduler = fsrs();

interface SerializedCard {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: string | null;
}

interface StoredSchedulerData {
  adapter: string;
  schemaVersion: 1;
  card: SerializedCard;
}

export class FsrsScheduler implements SchedulerPort {
  create(input: { now: string }): SchedulerState {
    const card = createEmptyCard(new Date(input.now));
    return toState(card);
  }

  review(input: SchedulerReviewInput): SchedulerState {
    const card = fromData(input.current.data);
    const next = scheduler.next(card, new Date(input.reviewedAt), toGrade(input.rating)).card;
    return toState(next);
  }

  statusFromData(data: SchedulerState['data']): SchedulableReviewCardStatus {
    return statusForState(fromData(data).state);
  }
}

export function createFsrsScheduler(): SchedulerPort {
  return new FsrsScheduler();
}

function toGrade(rating: ReviewRating): Grade {
  switch (rating) {
    case 'again':
      return Rating.Again;
    case 'hard':
      return Rating.Hard;
    case 'good':
      return Rating.Good;
    case 'easy':
      return Rating.Easy;
  }
}

function toState(card: Card): SchedulerState {
  const status = statusForState(card.state);
  return {
    status,
    dueAt: card.due.toISOString(),
    data: {
      adapter: adapterVersion,
      schemaVersion: 1,
      card: {
        due: card.due.toISOString(),
        stability: card.stability,
        difficulty: card.difficulty,
        elapsed_days: card.elapsed_days,
        scheduled_days: card.scheduled_days,
        learning_steps: card.learning_steps,
        reps: card.reps,
        lapses: card.lapses,
        state: card.state,
        last_review: card.last_review?.toISOString() ?? null,
      },
    } satisfies JsonObject as JsonObject,
  };
}

function statusForState(state: number | string): SchedulableReviewCardStatus {
  return state === State.New
    ? 'new'
    : state === State.Learning
      ? 'learning'
      : state === State.Review
        ? 'review'
        : 'relearning';
}

function fromData(data: SchedulerState['data']): CardInput {
  if (
    data === null ||
    Array.isArray(data) ||
    typeof data !== 'object' ||
    data.adapter !== adapterVersion ||
    data.schemaVersion !== 1 ||
    data.card === null ||
    Array.isArray(data.card) ||
    typeof data.card !== 'object'
  ) {
    return invalid('Review card scheduler data is unsupported', { field: 'schedulerData' });
  }
  const stored = data.card as unknown as SerializedCard;
  const parsed = new Date(stored.due);
  if (!Number.isFinite(parsed.getTime()) || !Number.isInteger(stored.state)) {
    return invalid('Review card scheduler data is malformed', { field: 'schedulerData' });
  }
  const card: CardInput = {
    due: parsed,
    stability: finite(stored.stability),
    difficulty: finite(stored.difficulty),
    elapsed_days: finite(stored.elapsed_days),
    scheduled_days: finite(stored.scheduled_days),
    learning_steps: finite(stored.learning_steps),
    reps: finite(stored.reps),
    lapses: finite(stored.lapses),
    state: stored.state,
    last_review: stored.last_review === null ? null : new Date(stored.last_review),
  };
  return card;
}

function finite(value: number): number {
  if (!Number.isFinite(value))
    return invalid('Review card scheduler data is malformed', { field: 'schedulerData' });
  return value;
}
