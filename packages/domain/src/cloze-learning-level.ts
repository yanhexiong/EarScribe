import type { ClozeLevelBasis, ClozeLevelHistoryEntry } from '@listening/contracts';

export const CLOZE_LEVEL_ALGORITHM_VERSION = 'cloze-level-80pct-adapted-v1';

// User-selected conservative target, informed by the 85% rule (Wilson et al., 2019).
const targetMissRate = 0.2;
// Cold start matches the center of the former easy quantile window.
const initialLevel = 0.3;
// Fewer than three blanks are too little evidence for a level update.
const minimumSessionBlanks = 3;
// Smaller sessions receive proportional weight; ten blanks provide full weight.
const fullWeightBlankCount = 10;
// User-selected engineering step factor and per-session cap; Wilson et al. does not specify these.
const adjustmentRate = 0.6;
const maximumStep = 0.08;
// Keep the learner level away from zero and one so the difficulty window retains width.
const minimumLevel = 0.05;
const maximumLevel = 0.95;
const targetBandLower = 0.15;
const targetBandUpper = 0.25;
const retainedHistoryCount = 200;

export interface CompletedClozeSession {
  completedAt: string;
  sessionId: string;
  exerciseTitle: string;
  blanks: number;
  missedBlanks: number;
}

export interface FoldedClozeLearningLevel {
  level: number;
  basis: ClozeLevelBasis;
  history: ClozeLevelHistoryEntry[];
}

/** Replays completed dictation sessions; corrections and review attempts are resolved upstream. */
export function foldClozeLearningLevel(
  completedSessions: readonly CompletedClozeSession[],
): FoldedClozeLearningLevel {
  const ordered = [...completedSessions].sort(
    (left, right) =>
      left.completedAt.localeCompare(right.completedAt) ||
      left.sessionId.localeCompare(right.sessionId),
  );
  let level = initialLevel;
  let blankTotal = 0;
  const history: ClozeLevelHistoryEntry[] = [];

  for (const session of ordered) {
    validateSession(session);
    blankTotal += session.blanks;
    const levelBefore = level;
    const miss = session.blanks === 0 ? 0 : session.missedBlanks / session.blanks;
    if (session.blanks >= minimumSessionBlanks) level = advanceLevel(level, miss, session.blanks);
    history.push({
      completedAt: session.completedAt,
      sessionId: session.sessionId,
      exerciseTitle: session.exerciseTitle,
      blanks: session.blanks,
      miss,
      levelBefore,
      levelAfter: level,
    });
  }

  const latest = ordered.at(-1);
  return {
    level,
    basis: {
      sessions: ordered.length,
      blanks: blankTotal,
      updatedAt: latest?.completedAt ?? null,
    },
    history: history.slice(-retainedHistoryCount),
  };
}

function advanceLevel(level: number, miss: number, blanks: number): number {
  if (miss >= targetBandLower && miss <= targetBandUpper) return level;
  const weight = Math.min(1, blanks / fullWeightBlankCount);
  const delta = clamp(adjustmentRate * weight * (targetMissRate - miss), -maximumStep, maximumStep);
  return clamp(level + delta, minimumLevel, maximumLevel);
}

function validateSession(session: CompletedClozeSession): void {
  if (
    !session.sessionId ||
    !session.completedAt ||
    !Number.isInteger(session.blanks) ||
    session.blanks < 0 ||
    !Number.isInteger(session.missedBlanks) ||
    session.missedBlanks < 0 ||
    session.missedBlanks > session.blanks
  ) {
    throw new RangeError('完成的听写会话统计无效');
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
