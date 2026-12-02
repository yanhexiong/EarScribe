import { useEffect, useRef, useState } from 'react';
import type { TaskProgressStep } from '@listening/contracts';

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** Bytes for people: "305 MB", "1.51 GB", "12.4 MB". */
export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value >= GB) return `${(value / GB).toFixed(2)} GB`;
  if (value >= MB) return `${(value / MB).toFixed(value >= 100 * MB ? 0 : 1)} MB`;
  return `${Math.round(value / KB)} KB`;
}

/** A clock reading such as "4:05" or "1:02:03". */
export function formatClock(milliseconds: number): string {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

type MeasuredStep = Pick<TaskProgressStep, 'completedUnits' | 'totalUnits' | 'unit'>;

/**
 * The amount done for steps whose unit the client formats (bytes, seconds). Counted steps return
 * null so callers keep their "帧 12/40" wording with the server's unitLabel.
 */
export function formatMeasuredAmount(step: MeasuredStep): string | null {
  const { completedUnits: done, totalUnits: total } = step;
  if (done === undefined) return null;
  if (step.unit === 'bytes')
    return total === undefined
      ? `已完成 ${formatBytes(done)}`
      : `${formatBytes(done)} / ${formatBytes(total)}`;
  if (step.unit === 'seconds')
    return total === undefined
      ? formatClock(done * 1000)
      : `${formatClock(done * 1000)} / ${formatClock(total * 1000)}`;
  return null;
}

export interface ProgressSample {
  atMs: number;
  done: number;
}

/** How far back the rate looks: long enough to smooth chunked writes, short enough to follow a stall. */
export const RATE_WINDOW_MS = 15_000;

/** Adds a sample, starting over when the amount goes back (a restarted step). */
export function pushSample(
  samples: readonly ProgressSample[],
  sample: ProgressSample,
  windowMs = RATE_WINDOW_MS,
): ProgressSample[] {
  const last = samples.at(-1);
  if (last && (sample.done < last.done || sample.atMs < last.atMs)) return [sample];
  return [...samples.filter((item) => item.atMs >= sample.atMs - windowMs), sample];
}

/** Units per second across the samples, or null until they span two seconds. */
export function sampleRate(samples: readonly ProgressSample[]): number | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || last.atMs - first.atMs < 2000) return null;
  return (last.done - first.done) / ((last.atMs - first.atMs) / 1000);
}

/**
 * Measures speed from successive polls of one step. The server reports only amounts, so the
 * rate comes from what this page has seen; `nowMs` should tick about once a second so a stalled
 * transfer slows down instead of keeping its last speed.
 */
export function useProgressRate(
  stepKey: string | null,
  done: number | undefined,
  total: number | undefined,
  nowMs: number,
) {
  const store = useRef<{ key: string | null; samples: ProgressSample[] }>({
    key: null,
    samples: [],
  });
  const [perSecond, setPerSecond] = useState<number | null>(null);
  useEffect(() => {
    const current = store.current;
    if (stepKey === null || done === undefined) {
      current.key = stepKey;
      current.samples = [];
      setPerSecond(null);
      return;
    }
    if (current.key !== stepKey) {
      current.key = stepKey;
      current.samples = [];
    }
    current.samples = pushSample(current.samples, { atMs: nowMs, done });
    setPerSecond(sampleRate(current.samples));
  }, [stepKey, done, nowMs]);
  const remainingMs =
    perSecond && perSecond > 0 && done !== undefined && total !== undefined && total > done
      ? ((total - done) / perSecond) * 1000
      : null;
  return { perSecond, remainingMs };
}
