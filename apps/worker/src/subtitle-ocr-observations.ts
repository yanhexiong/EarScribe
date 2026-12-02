import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  planSubtitleCropObservations,
  supplementCropWords,
  supplementSubtitleObservations,
  type CropObservation,
  type SubtitleCue,
} from '@listening/materials';
import {
  previewSubtitleOcr,
  videoFrameBatch,
  type Job,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import type { SubtitleOcrPreviewFrame, SubtitleOcrTaskInput } from '@listening/contracts';
import type { AuthoringProgress } from './job-context.js';
import type { SubtitleOcrFrameStageResult } from './subtitle-ocr-frame-stage.js';

export interface SubtitleOcrObservationContext {
  runtime: Runtime;
  job: Job;
  engine: SubtitleOcrEngine;
  taskInput: SubtitleOcrTaskInput;
  materialId: string;
  startMs: number;
  endMs: number;
  stepMs: number;
  signal: AbortSignal;
  active(): void;
  progress: AuthoringProgress;
  frameStage: SubtitleOcrFrameStageResult;
}

export interface SubtitleOcrCaptionObservations {
  frames: SubtitleOcrPreviewFrame[];
  supplementalCount: number;
}

export async function collectCaptionObservations(
  context: SubtitleOcrObservationContext,
): Promise<SubtitleOcrCaptionObservations> {
  const { frameStage } = context;
  const keyframePlan = frameStage.keyframePlan;
  if (!context.engine.adaptiveObservations || !keyframePlan)
    return { frames: frameStage.frames, supplementalCount: 0 };

  let supplementalCount = 0;
  const sampled = await supplementSubtitleObservations(
    frameStage.frames,
    context.endMs,
    async (requests) => {
      const extra: SubtitleOcrPreviewFrame[] = [];
      for (let offset = 0; offset < requests.length; offset += 8) {
        context.active();
        const batch = requests.slice(offset, offset + 8);
        const key =
          'ocr-observations-' +
          keyframePlan.version +
          '-' +
          frameStage.engineKey +
          '-' +
          createHash('sha256').update(JSON.stringify(batch)).digest('hex').slice(0, 16);
        const cached = context.runtime.jobs.getCheckpoint(context.job.id, key) as
          SubtitleOcrPreviewFrame[] | undefined;
        if (cached) {
          extra.push(...cached);
          continue;
        }
        context.progress(
          'observations',
          '补充独立字幕观察',
          `${supplementalCount + offset} 帧`,
          offset,
          requests.length,
        );
        const images = await Promise.all(
          batch.map(async (request) => {
            const index = Math.round((request.atMs - context.startMs) / context.stepMs);
            if (Math.round(context.startMs + index * context.stepMs) === request.atMs) {
              try {
                return await readFile(
                  join(
                    dirname(keyframePlan.entries[0]!.filename),
                    keyframePlan.version + '-' + index + '.jpg',
                  ),
                );
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                // A checkpoint may outlive optional extracted crops. Re-seek this frame.
              }
            }
            return (
              await videoFrameBatch(
                context.runtime,
                context.materialId,
                [request.atMs],
                context.engine.preferredWidth ?? 960,
                context.taskInput.region,
                context.signal,
              )
            )[0]!;
          }),
        );
        const result = await previewSubtitleOcr(
          context.runtime,
          context.materialId,
          {
            region: context.taskInput.region,
            lineFilter: context.taskInput.lineFilter,
            timestampsMs: batch.map((request) => request.atMs),
          },
          context.engine,
          context.signal,
          false,
          { cache: frameStage.cropCache, images },
        );
        context.active();
        const saved = result.frames.map((frame, index) => ({
          ...frame,
          visualGroupStartMs: batch[index]!.visualGroupStartMs,
          recognitionAtMs: frame.atMs,
          cropUrl: null,
        }));
        context.runtime.jobs.checkpoint(context.job.id, key, saved, context.job.runId);
        extra.push(...saved);
      }
      supplementalCount += requests.length;
      return extra;
    },
    context.stepMs,
  );
  context.runtime.jobs.checkpoint(
    context.job.id,
    'ocrObservations',
    {
      version: 'caption-v1',
      additional: sampled.requests.length,
      counts: sampled.counts,
      insufficient: sampled.insufficient,
    },
    context.job.runId,
  );
  if (sampled.insufficient.length)
    frameStage.recognitionWarnings.add(
      `${sampled.insufficient.length} 条字幕不足 3 次可靠文字观察（含短时画面或背景文字），已保留原始证据，请试听校对。`,
    );
  return { frames: sampled.frames, supplementalCount };
}

export interface SubtitleOcrCropWordInput extends Omit<
  SubtitleOcrObservationContext,
  'frameStage'
> {
  frameStage: Pick<SubtitleOcrFrameStageResult, 'frames' | 'keyframePlan'>;
  cues: SubtitleCue[];
  referenceFrames: SubtitleOcrPreviewFrame[];
}

export interface SubtitleOcrCropWordResult {
  cues: SubtitleCue[];
  warnings: string[];
}

export async function collectCropWordObservations(
  context: SubtitleOcrCropWordInput,
): Promise<SubtitleOcrCropWordResult> {
  const { frameStage } = context;
  const keyframePlan = frameStage.keyframePlan;
  if (!context.engine.adaptiveObservations || !context.engine.recognizeCropWords || !keyframePlan)
    return { cues: context.cues, warnings: [] };

  const selected = planSubtitleCropObservations(context.cues, frameStage.frames);
  const observations: CropObservation[] = [];
  for (const atMs of selected) {
    context.active();
    const key = `ocr-crop-words-v2-${keyframePlan.version}-${atMs}`;
    let words = context.runtime.jobs.getCheckpoint(context.job.id, key) as
      CropObservation['words'] | undefined;
    if (!words) {
      context.progress(
        'observations',
        '补充同一字幕行的词框证据',
        `${observations.length}/${selected.length} 帧`,
        observations.length,
        selected.length,
      );
      const index = Math.round((atMs - context.startMs) / context.stepMs);
      const cachedFile = join(
        dirname(keyframePlan.entries[0]!.filename),
        `${keyframePlan.version}-${index}.jpg`,
      );
      let temporary: string | undefined;
      try {
        try {
          await readFile(cachedFile);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          temporary = join(context.runtime.dir, 'tmp', randomUUID() + '.jpg');
          await writeFile(
            temporary,
            (
              await videoFrameBatch(
                context.runtime,
                context.materialId,
                [atMs],
                context.engine.preferredWidth ?? 960,
                context.taskInput.region,
                context.signal,
              )
            )[0]!,
          );
        }
        words = await context.engine.recognizeCropWords(temporary ?? cachedFile, context.signal);
        context.active();
        context.runtime.jobs.checkpoint(context.job.id, key, words, context.job.runId);
      } finally {
        if (temporary) await rm(temporary, { force: true });
      }
    }
    observations.push({ atMs, words });
  }
  const result = supplementCropWords(context.cues, context.referenceFrames, observations);
  context.runtime.jobs.checkpoint(
    context.job.id,
    'subtitleCropWords',
    {
      version: 'same-line-v2',
      observations,
      changes: result.changes,
      rejected: result.rejected,
    },
    context.job.runId,
  );
  return {
    cues: result.cues,
    warnings: result.changes.length
      ? [
          `已根据同一字幕行的多帧词框证据补回 ${result.changes.reduce((count, change) => count + change.words.length, 0)} 个词，请校对；未删除正常观察中的文字。`,
        ]
      : [],
  };
}
