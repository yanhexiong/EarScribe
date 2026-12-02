export interface ClozeLevelBasis {
  sessions: number;
  blanks: number;
  updatedAt: string | null;
}

export interface ClozeLevelHistoryEntry {
  completedAt: string;
  sessionId: string;
  exerciseTitle: string;
  blanks: number;
  miss: number;
  levelBefore: number;
  levelAfter: number;
}

export interface ClozeLevelView {
  level: number;
  step: number;
  basis: ClozeLevelBasis;
  history: ClozeLevelHistoryEntry[];
}
