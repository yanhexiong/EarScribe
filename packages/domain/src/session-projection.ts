import type {
  AppState,
  Blank,
  PracticeSegment,
  Segment,
  SessionDetail,
} from '@listening/contracts';
import { countWords } from '@listening/contracts';
import { notFound } from './errors.js';

export function projectSessionDetail(
  state: AppState,
  sessionId: string,
  learnerId?: string,
): SessionDetail {
  const session = state.sessions.find(
    (entry) => entry.id === sessionId && (!learnerId || entry.learnerId === learnerId),
  );
  if (!session) return notFound('session', sessionId);

  const exerciseVersion = state.exerciseVersions.find(
    (entry) => entry.id === session.exerciseVersionId,
  );
  if (!exerciseVersion) return notFound('exercise_version', session.exerciseVersionId);
  const exercise = state.exercises.find((entry) => entry.id === exerciseVersion.exerciseId);
  if (!exercise) return notFound('exercise', exerciseVersion.exerciseId);

  const blanksById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  const blanks = exerciseVersion.blankIds
    .map((id) => blanksById.get(id))
    .filter((blank): blank is Blank => Boolean(blank));
  const segments = orderedSegments(state, exerciseVersion.segmentIds);
  const blanksBySegment = new Map<string, Blank[]>();
  for (const blank of blanks) {
    const segmentBlanks = blanksBySegment.get(blank.segmentId) ?? [];
    segmentBlanks.push(blank);
    blanksBySegment.set(blank.segmentId, segmentBlanks);
  }

  const draft = state.sessionDrafts.find((entry) => entry.sessionId === session.id);
  if (!draft) return notFound('session_draft', session.id);

  const attempts = state.attempts
    .filter((attempt) => attempt.sessionId === session.id)
    .sort((left, right) => left.submittedAt.localeCompare(right.submittedAt));
  const attemptIds = new Set(attempts.map((attempt) => attempt.id));

  return {
    session,
    exercise,
    exerciseVersion,
    segments: segments.map((segment) =>
      practiceSegment(segment, blanksBySegment.get(segment.id) ?? []),
    ),
    blanks: blanks.map((blank) => ({
      id: blank.id,
      segmentId: blank.segmentId,
      wordCount: Math.max(1, countWords(blank.answer)),
    })),
    draft,
    attempts,
    corrections: state.attemptCorrections.filter((correction) =>
      attemptIds.has(correction.attemptId),
    ),
  };
}

export function orderedSegments(state: AppState, segmentIds: readonly string[]): Segment[] {
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
  return segmentIds
    .map((id) => segmentsById.get(id))
    .filter((segment): segment is Segment => Boolean(segment))
    .sort((left, right) => left.ordinal - right.ordinal);
}

export function practiceSegment(segment: Segment, blanks: readonly Blank[]): PracticeSegment {
  return {
    id: segment.id,
    ordinal: segment.ordinal,
    clozeText: clozeText(segment, blanks),
    timeStartMs: segment.timeStartMs,
    timeEndMs: segment.timeEndMs,
    ...(segment.playbackStartMs != null && segment.playbackEndMs != null
      ? { playbackStartMs: segment.playbackStartMs, playbackEndMs: segment.playbackEndMs }
      : {}),
  };
}

function clozeText(segment: Segment, blanks: readonly Blank[]): string {
  let result = segment.text;
  for (const blank of [...blanks].sort((left, right) => right.startOffset - left.startOffset)) {
    result = `${result.slice(0, blank.startOffset)}{{blank:${blank.id}}}${result.slice(blank.endOffset)}`;
  }
  return result;
}
