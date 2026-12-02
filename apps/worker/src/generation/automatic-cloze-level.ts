import type { ClozeLevelView, JsonObject } from '@listening/contracts';
import type { Job } from '@listening/runtime';

export interface AutomaticClozeLevelSnapshot {
  level: number;
  basis: { sessions: number; blanks: number };
}

export function automaticLevelGenerationSettings(
  snapshot: AutomaticClozeLevelSnapshot,
): JsonObject {
  return {
    selector: 'evidence',
    difficulty: 'auto',
    level: snapshot.level,
    levelBasis: snapshot.basis,
  };
}

const checkpointKey = 'automaticClozeLevel';

/** Reads the level once per task run and reuses it when the run resumes from checkpoints. */
export function automaticClozeLevelSnapshot(
  job: Job,
  readLevel: () => ClozeLevelView,
  checkpoint: (key: string, value: unknown) => void,
): AutomaticClozeLevelSnapshot | undefined {
  if (
    job.type !== 'generate' ||
    job.input.selector !== 'evidence' ||
    (job.input.difficulty !== undefined && job.input.difficulty !== 'auto')
  )
    return undefined;

  const saved = job.checkpoints[checkpointKey];
  if (saved !== undefined) return decodeSnapshot(saved);
  const current = readLevel();
  const snapshot: AutomaticClozeLevelSnapshot = {
    level: current.level,
    basis: { sessions: current.basis.sessions, blanks: current.basis.blanks },
  };
  checkpoint(checkpointKey, snapshot);
  return snapshot;
}

function decodeSnapshot(value: unknown): AutomaticClozeLevelSnapshot {
  if (!isRecord(value) || !isRecord(value.basis))
    throw new Error('自动难度检查点无效，请重新开始生成任务');
  const level = value.level;
  const sessions = value.basis.sessions;
  const blanks = value.basis.blanks;
  if (
    typeof level !== 'number' ||
    !Number.isFinite(level) ||
    level < 0.05 ||
    level > 0.95 ||
    typeof sessions !== 'number' ||
    !Number.isInteger(sessions) ||
    sessions < 0 ||
    typeof blanks !== 'number' ||
    !Number.isInteger(blanks) ||
    blanks < 0
  )
    throw new Error('自动难度检查点无效，请重新开始生成任务');
  return {
    level,
    basis: { sessions, blanks },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
