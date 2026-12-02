import { describe, expect, it } from 'vitest';
import { foldClozeLearningLevel, type CompletedClozeSession } from './cloze-learning-level.js';

describe('foldClozeLearningLevel', () => {
  it('starts at 0.30 and is deterministic for identical history', () => {
    expect(foldClozeLearningLevel([])).toEqual({
      level: 0.3,
      basis: { sessions: 0, blanks: 0, updatedAt: null },
      history: [],
    });
    const sessions = [session('b', '2026-01-02', 10, 0), session('a', '2026-01-01', 10, 10)];
    expect(foldClozeLearningLevel(sessions)).toEqual(foldClozeLearningLevel(sessions));
  });

  it('raises or lowers a level by no more than 0.08 per completed session', () => {
    expect(foldClozeLearningLevel([session('all-correct', '2026-01-01', 10, 0)]).level).toBeCloseTo(
      0.38,
    );
    expect(foldClozeLearningLevel([session('all-wrong', '2026-01-01', 10, 10)]).level).toBeCloseTo(
      0.22,
    );
  });

  it('uses fractional weight below ten blanks and does not update below three', () => {
    expect(foldClozeLearningLevel([session('small', '2026-01-01', 2, 0)]).level).toBe(0.3);
    expect(foldClozeLearningLevel([session('weighted', '2026-01-01', 5, 0)]).level).toBe(0.36);
  });

  it.each([0.15, 0.2, 0.25])('keeps the level unchanged at target miss rate %s', (miss) => {
    expect(foldClozeLearningLevel([session('target', '2026-01-01', 20, miss * 20)]).level).toBe(
      0.3,
    );
  });

  it('changes just outside each target-band edge', () => {
    const below = foldClozeLearningLevel([session('below', '2026-01-01', 100, 14)]).level;
    const above = foldClozeLearningLevel([session('above', '2026-01-01', 100, 26)]).level;
    expect(below).toBeGreaterThan(0.3);
    expect(above).toBeLessThan(0.3);
  });

  it('clamps the learner level to its supported bounds', () => {
    const allCorrect = Array.from({ length: 20 }, (_, index) =>
      session(`correct-${index}`, `2026-01-${String(index + 1).padStart(2, '0')}`, 10, 0),
    );
    const allWrong = Array.from({ length: 20 }, (_, index) =>
      session(`wrong-${index}`, `2026-02-${String(index + 1).padStart(2, '0')}`, 10, 10),
    );
    expect(foldClozeLearningLevel(allCorrect).level).toBe(0.95);
    expect(foldClozeLearningLevel(allWrong).level).toBe(0.05);
  });

  it('folds every completed session while returning only the latest 200 entries', () => {
    const sessions = Array.from({ length: 205 }, (_, index) =>
      session(
        `session-${String(index).padStart(3, '0')}`,
        `2026-${String(Math.floor(index / 28) + 1).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')}`,
        10,
        0,
      ),
    );
    const result = foldClozeLearningLevel(sessions);
    expect(result.basis).toEqual({
      sessions: 205,
      blanks: 2050,
      updatedAt: sessions.at(-1)?.completedAt,
    });
    expect(result.history).toHaveLength(200);
    expect(result.history[0]?.sessionId).toBe('session-005');
    expect(result.level).toBeGreaterThan(0.3);
  });
});

function session(
  sessionId: string,
  completedAt: string,
  blanks: number,
  missedBlanks: number,
): CompletedClozeSession {
  return { sessionId, completedAt, exerciseTitle: sessionId, blanks, missedBlanks };
}
