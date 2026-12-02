import { mkdir, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { videoFrameBatch, type Runtime, type Job } from '@listening/runtime';
import { SubtitleChangeDetector, SUBTITLE_KEYFRAME_ALGORITHM } from '@listening/runtime';
import type { SubtitleRegion } from '@listening/contracts';

export interface KeyframeEntry {
  atMs: number;
  startIndex: number;
  endIndex: number;
  filename: string;
  visualGroupStartMs?: number;
}
export interface KeyframePlan {
  version: string;
  entries: KeyframeEntry[];
  frameCount: number;
  extractionMs: number;
  selectionMs: number;
}
export interface PreparedKeyframePlan {
  plan: KeyframePlan;
  reused: boolean;
  backpressureMs: number;
}
export type KeyframeEntryConsumer = (entry: KeyframeEntry) => Promise<void>;
/** Keep every sampling timestamp; only recognition input is reduced. Resume uses the same plan. */
export async function prepareSubtitleKeyframes(
  runtime: Runtime,
  job: Job,
  options: {
    materialId: string;
    videoKey: string;
    start: number;
    end: number;
    step: number;
    region: SubtitleRegion;
    width: number;
    threshold: number;
    maxReuseMs?: number;
    decodeThreads?: number;
    adaptiveObservations?: boolean;
    signal: AbortSignal;
    progress: (done: number, total: number) => void;
    onEntry?: KeyframeEntryConsumer;
  },
): Promise<PreparedKeyframePlan> {
  const { signal, progress, onEntry, decodeThreads, ...identity } = options;
  if (onEntry && options.adaptiveObservations)
    throw new Error('Adaptive subtitle observations require the complete keyframe plan');
  const version = createHash('sha256')
    .update(JSON.stringify({ algorithm: SUBTITLE_KEYFRAME_ALGORITHM, ...identity }))
    .digest('hex')
    .slice(0, 20);
  const key = 'ocrKeyframePlan-' + version;
  const cached = runtime.jobs.getCheckpoint(job.id, key) as KeyframePlan | undefined;
  if (cached) {
    const present = await Promise.allSettled(cached.entries.map((e) => access(e.filename)));
    if (present.every((r) => r.status === 'fulfilled')) {
      progress(cached.frameCount, cached.frameCount);
      let backpressureMs = 0;
      if (onEntry) {
        for (const entry of cached.entries) {
          const backpressureStarted = performance.now();
          await onEntry(entry);
          backpressureMs += performance.now() - backpressureStarted;
        }
      }
      return { plan: cached, reused: true, backpressureMs };
    }
  }
  const directory = join(runtime.dir, 'tmp', 'subtitle-keyframes-' + job.id);
  await mkdir(directory, { recursive: true });
  const frameCount = Math.ceil((options.end - options.start) / options.step);
  const detector = new SubtitleChangeDetector(options.threshold);
  const plan: KeyframePlan = {
    version,
    entries: [],
    frameCount,
    extractionMs: 0,
    selectionMs: 0,
  };
  let backpressureMs = 0;
  let visualGroupStartMs = options.start;
  const allEntries: KeyframeEntry[] = [];
  for (let offset = 0; offset < frameCount; offset += 32) {
    signal.throwIfAborted();
    runtime.jobs.assertLease(job.id, job.runId);
    const times = Array.from({ length: Math.min(32, frameCount - offset) }, (_, i) =>
      Math.round(options.start + (offset + i) * options.step),
    );
    const extractionStarted = performance.now();
    const crops = await videoFrameBatch(
      runtime,
      options.materialId,
      times,
      options.width,
      options.region,
      signal,
      decodeThreads,
    );
    plan.extractionMs += performance.now() - extractionStarted;
    for (let localIndex = 0; localIndex < crops.length; localIndex += 1) {
      const selectionStarted = performance.now();
      const index = offset + localIndex;
      const atMs = times[localIndex]!;
      const bytes = crops[localIndex]!;
      signal.throwIfAborted();
      const changed = detector.accept(bytes).changed;
      if (changed) visualGroupStartMs = atMs;
      if (options.adaptiveObservations) {
        const filename = join(directory, version + '-' + index + '.jpg');
        await writeFile(filename, bytes);
        allEntries.push({
          atMs,
          startIndex: index,
          endIndex: index + 1,
          filename,
          visualGroupStartMs,
        });
        plan.selectionMs += performance.now() - selectionStarted;
        continue;
      }
      const previous = plan.entries.at(-1);
      let completedEntry: KeyframeEntry | undefined;
      if (
        changed ||
        (options.maxReuseMs && (!previous || atMs - previous.atMs >= options.maxReuseMs))
      ) {
        if (previous) {
          previous.endIndex = index;
          completedEntry = previous;
        }
        const filename = join(directory, version + '-' + index + '.jpg');
        await writeFile(filename, bytes);
        plan.entries.push({
          atMs,
          startIndex: index,
          endIndex: frameCount,
          filename,
          visualGroupStartMs,
        });
      }
      plan.selectionMs += performance.now() - selectionStarted;
      if (onEntry && completedEntry) {
        const backpressureStarted = performance.now();
        await onEntry(completedEntry);
        backpressureMs += performance.now() - backpressureStarted;
      }
    }
    progress(offset + crops.length, frameCount);
  }
  if (options.adaptiveObservations) {
    plan.entries = allEntries.filter(
      (entry, i) =>
        i === 0 ||
        i === allEntries.length - 1 ||
        entry.visualGroupStartMs !== allEntries[i - 1]?.visualGroupStartMs ||
        entry.visualGroupStartMs !== allEntries[i + 1]?.visualGroupStartMs,
    );
    plan.entries.forEach((entry, i) => {
      entry.endIndex = plan.entries[i + 1]?.startIndex ?? frameCount;
    });
  }
  if (onEntry && !options.adaptiveObservations) {
    const backpressureStarted = performance.now();
    for (const entry of plan.entries.slice(-1)) await onEntry(entry);
    backpressureMs += performance.now() - backpressureStarted;
  }
  runtime.jobs.checkpoint(job.id, key, plan, job.runId);
  return { plan, reused: false, backpressureMs };
}
