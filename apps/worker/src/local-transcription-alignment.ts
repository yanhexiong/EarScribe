import {
  createDefaultAudioTextAligner,
  type AcousticAlignerPort,
  type AcousticAlignmentProgress,
  type AudioTextAlignmentResult,
} from '@listening/materials';
import type { StoredMedia } from '@listening/runtime';
import type {
  ParsedLocalTranscriptionInput,
  LocalTranscriptionProgress,
} from './local-transcription-recognition.js';
import type { PreparedLocalTranscript } from './local-transcription-text.js';
import type { startAcousticPreparation } from './local-acoustic-preparation.js';

export interface LocalTranscriptionClip {
  path: string;
  offsetMs: number;
}

export type AcousticPreparationHandle = Pick<ReturnType<typeof startAcousticPreparation>, 'ready'>;

export interface AlignLocalTranscriptInput {
  prepared: PreparedLocalTranscript;
  acousticAligner: AcousticAlignerPort;
  preparation: AcousticPreparationHandle;
  input: ParsedLocalTranscriptionInput;
  media: StoredMedia;
  clip: LocalTranscriptionClip;
  useWhisperTiming?: boolean;
  signal: AbortSignal;
  active(): void;
  progress: LocalTranscriptionProgress;
}

function markNeedsReviewAlignment(
  alignment: AudioTextAlignmentResult,
  options: { evidence?: string; clearSegmentConfidence?: boolean } = {},
): AudioTextAlignmentResult {
  return {
    ...alignment,
    status: 'needs_review',
    segments: alignment.segments.map((segment) => ({
      ...segment,
      status:
        segment.timeStartMs !== null && segment.timeEndMs !== null ? 'needs_review' : 'unmatched',
      confidence: options.clearSegmentConfidence ? null : segment.confidence,
      evidence:
        options.evidence &&
        segment.timeStartMs !== null &&
        segment.timeEndMs !== null &&
        !segment.evidence.includes(options.evidence)
          ? [...segment.evidence, options.evidence]
          : segment.evidence,
    })),
    words: alignment.words.map((word) => ({
      ...word,
      status: word.timeStartMs !== null && word.timeEndMs !== null ? 'needs_review' : 'unmatched',
      evidence:
        options.evidence &&
        word.timeStartMs !== null &&
        word.timeEndMs !== null &&
        !word.evidence.includes(options.evidence)
          ? [...word.evidence, options.evidence]
          : word.evidence,
    })),
  };
}

/** Aligns the prepared transcript without taking ownership of audio or model resources. */
export async function alignLocalTranscript(
  input: AlignLocalTranscriptInput,
): Promise<AudioTextAlignmentResult> {
  const {
    prepared,
    acousticAligner,
    preparation,
    input: task,
    media,
    clip,
    signal,
    active,
    progress,
  } = input;
  if (prepared.detectedLanguage !== 'en' || input.useWhisperTiming) {
    if (input.useWhisperTiming)
      progress(
        'local-whisper-timing',
        '保留 Whisper 词级时间',
        '可手动校对时间，或下载声学对齐组件后重新对齐。',
      );
    const alignment = await createDefaultAudioTextAligner().align({
      document: prepared.document,
      audio: {
        durationMs: media.durationMs,
        mediaId: media.id,
        language: prepared.detectedLanguage,
        originalOffsetMs: 0,
      },
      timedTranscript: {
        words: prepared.normalizedWords,
        transcriptText: prepared.transcription.text,
        provider: `faster-whisper:${task.modelId}`,
      },
    });
    return markNeedsReviewAlignment(alignment, {
      evidence: 'local_whisper_word_timestamps',
      clearSegmentConfidence: true,
    });
  }

  await preparation.ready();
  const stageKeys = new Map<string, string>();
  let stageIndex = 0;
  active();
  progress('local-acoustic-alignment', '英语声学对齐', '正在使用本地模型定位句子时间。');
  const alignment = await acousticAligner.align({
    document: prepared.document,
    audioPath: clip.path,
    audio: {
      durationMs: media.durationMs,
      mediaId: media.id,
      originalOffsetMs: clip.offsetMs,
    },
    signal,
    onProgress: (event: AcousticAlignmentProgress) => {
      let key = stageKeys.get(event.label);
      if (event.status === 'running' || !key) {
        key = `local-acoustic-${++stageIndex}`;
        stageKeys.set(event.label, key);
      }
      progress(
        key,
        `英语声学对齐：${event.label}`,
        event.durationMs === undefined
          ? '本地声学模型正在处理。'
          : `本阶段用时 ${Math.round(event.durationMs)} 毫秒。`,
        event.completed,
        event.total,
        event.unitLabel,
        event.unit ?? (event.completed === undefined ? undefined : 'seconds'),
      );
    },
  });
  active();
  const reviewAlignment = markNeedsReviewAlignment(alignment);
  progress(
    'local-acoustic-result',
    '英语声学对齐完成',
    `匹配 ${alignment.matchedWordCount}/${alignment.sourceWordCount} 个词，结果仍需校对。`,
  );
  return reviewAlignment;
}
