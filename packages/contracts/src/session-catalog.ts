import type { ExerciseVersion } from './exercises.js';
import type { StudySession } from './learning.js';

/** Session-list rows contain counts, not full attempts or learning history. */
export interface SessionCatalogEntry {
  session: StudySession;
  exerciseVersion: ExerciseVersion;
  materialTitle?: string;
  completedSegments: number;
  totalSegments: number;
}
