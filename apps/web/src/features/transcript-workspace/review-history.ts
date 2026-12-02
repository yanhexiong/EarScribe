export interface TranscriptHistory<T> {
  past: T[][];
  future: T[][];
}

export function emptyTranscriptHistory<T>(): TranscriptHistory<T> {
  return { past: [], future: [] };
}

export function recordTranscriptEdit<T>(
  history: TranscriptHistory<T>,
  current: readonly T[],
  limit = 60,
): TranscriptHistory<T> {
  return {
    past: [...history.past, [...current]].slice(-limit),
    future: [],
  };
}

export function undoTranscriptEdit<T>(
  history: TranscriptHistory<T>,
  current: readonly T[],
): { history: TranscriptHistory<T>; segments: T[] } | null {
  const previous = history.past.at(-1);
  if (!previous) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, [...current]],
    },
    segments: [...previous],
  };
}

export function redoTranscriptEdit<T>(
  history: TranscriptHistory<T>,
  current: readonly T[],
): { history: TranscriptHistory<T>; segments: T[] } | null {
  const next = history.future.at(-1);
  if (!next) return null;
  return {
    history: {
      past: [...history.past, [...current]],
      future: history.future.slice(0, -1),
    },
    segments: [...next],
  };
}

/** Renames sentences in every snapshot, so undo survives the working draft taking new ids. */
export function remapTranscriptHistory<T extends { id: string }>(
  history: TranscriptHistory<T>,
  map: Readonly<Record<string, string>>,
): TranscriptHistory<T> {
  const rename = (rows: T[]) =>
    rows.map((row) => (map[row.id] ? { ...row, id: map[row.id]! } : row));
  return { past: history.past.map(rename), future: history.future.map(rename) };
}
