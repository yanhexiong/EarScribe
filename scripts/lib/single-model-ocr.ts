import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';
import { reviewChineseSubtitleLines, sortOcrReadingOrder } from '@listening/materials';

export interface RecognizedLine {
  text: string;
  confidence: number;
  box: number[][];
  wordSpans?: { text: string; left: number; right: number }[];
}

export interface ManifestEntry {
  index: number;
  atMs: number;
  startIndex: number;
  endIndex: number;
  image: string;
  baselineLines: SubtitleOcrPreviewLine[];
}

export interface SingleModelFrame extends SubtitleOcrPreviewFrame {
  observationOnly?: boolean;
}

export interface SingleModelManifest {
  jobId: string;
  keyframePlanKey: string;
  sampledFrameCount: number;
  selectedFrameCount: number;
  samplePeriodMs: number;
  durationMs: number;
  baselinePerformance: Record<string, number>;
  textProcessingConfig: { maxSentenceWords?: number; splitOnCommas?: boolean };
  entries: ManifestEntry[];
  baselineFrames: SingleModelFrame[];
}

export interface CandidateRow {
  index: number;
  atMs: number;
  startIndex: number;
  endIndex: number;
  lines: RecognizedLine[];
}

export interface CandidateRun {
  rows: CandidateRow[];
  wallSecondsIncludingWorkerStartup: number;
  perImageModelStageCpuSeconds: Record<string, number>;
}

function previewLines(lines: RecognizedLine[]): SubtitleOcrPreviewLine[] {
  const classified = lines
    .filter((line) => line.text.trim())
    .map((line) => {
      const language = /\p{Script=Han}/u.test(line.text)
        ? 'zh'
        : /[a-z]/i.test(line.text)
          ? 'en'
          : 'other';
      const xs = line.box.map((point) => point[0]!).filter(Number.isFinite);
      const ys = line.box.map((point) => point[1]!).filter(Number.isFinite);
      return {
        ...(xs.length === 4 && ys.length === 4
          ? {
              bounds: {
                left: Math.min(...xs),
                top: Math.min(...ys),
                right: Math.max(...xs),
                bottom: Math.max(...ys),
              },
            }
          : {}),
        text: line.text.trim(),
        ...(line.wordSpans?.length ? { wordSpans: line.wordSpans } : {}),
        confidence: Math.max(0, Math.min(1, line.confidence)),
        language,
        kept: language === 'en',
      } satisfies SubtitleOcrPreviewLine;
    });
  return sortOcrReadingOrder(reviewChineseSubtitleLines(classified));
}

export function candidateTimeline(manifest: SingleModelManifest, run: CandidateRun) {
  if (run.rows.length !== manifest.entries.length)
    throw new Error('Candidate count differs from the keyframe plan');
  const linesByIndex = new Array<SubtitleOcrPreviewLine[] | undefined>(manifest.sampledFrameCount);
  const recognitionByIndex = new Array<number | undefined>(manifest.sampledFrameCount);
  for (const entry of manifest.entries) {
    const candidate = run.rows[entry.index];
    if (
      !candidate ||
      candidate.index !== entry.index ||
      candidate.atMs !== entry.atMs ||
      candidate.startIndex !== entry.startIndex ||
      candidate.endIndex !== entry.endIndex
    )
      throw new Error(`Candidate does not match keyframe-plan entry ${entry.index}`);
    const lines = previewLines(candidate.lines);
    for (let index = entry.startIndex; index < entry.endIndex; index++) {
      linesByIndex[index] = lines;
      recognitionByIndex[index] = entry.atMs;
    }
  }
  return manifest.baselineFrames.map((frame, index) => {
    const lines = linesByIndex[index];
    const recognitionAtMs = recognitionByIndex[index];
    if (!lines || recognitionAtMs === undefined)
      throw new Error(`Keyframe plan does not cover sampled index ${index}`);
    if (frame.recognitionAtMs !== recognitionAtMs)
      throw new Error(`Plan timestamp differs from R25 at sampled index ${index}`);
    return { ...frame, lines };
  });
}

export function keyframeCheckpointBatches(
  manifest: SingleModelManifest,
  frames: SingleModelFrame[],
  batchSize = 32,
) {
  if (frames.length !== manifest.sampledFrameCount)
    throw new Error('Timeline length differs from the saved R25 frame count');
  return Array.from({ length: Math.ceil(manifest.entries.length / batchSize) }, (_, group) => {
    const offset = group * batchSize;
    const entries = manifest.entries.slice(offset, offset + batchSize);
    const batch = entries.flatMap((entry) =>
      frames.slice(entry.startIndex, entry.endIndex).map((frame) => ({
        ...frame,
        cropUrl: null,
        visualGroupStartMs:
          manifest.baselineFrames[entry.startIndex]?.visualGroupStartMs ?? frame.visualGroupStartMs,
        recognitionAtMs: entry.atMs,
      })),
    );
    return { offset, frames: batch };
  });
}
