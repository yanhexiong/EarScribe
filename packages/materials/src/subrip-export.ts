import type { Segment, SegmentTranslation, SubtitleExportFormat } from '@listening/contracts';

interface SubtitleCue {
  segmentId: string;
  startMs: number;
  endMs: number;
  source: string;
  translation: string;
}

function cleanText(text: string): string {
  return text
    .replace(/<\/?[a-z][^<>]*>/giu, '')
    .replace(/\{\\[^{}]*\}/gu, '')
    .replace(/[\u0009-\u000d\u0085\u2028\u2029]/gu, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\ufeff]/gu, '')
    .replace(/-->/gu, '→')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function subtitleExportSegments(
  segments: readonly Segment[],
  translations: readonly SegmentTranslation[],
) {
  const translated = new Map(translations.map((item) => [item.segmentId, item.text]));
  const cues: SubtitleCue[] = [];
  let skippedCount = 0;
  for (const segment of segments) {
    if (segment.metadata) continue;
    const startMs = segment.timeStartMs;
    const endMs = segment.timeEndMs;
    const source = cleanText(segment.text);
    if (
      segment.timingCleared ||
      startMs == null ||
      endMs == null ||
      !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) ||
      startMs < 0 ||
      endMs <= startMs ||
      !source
    ) {
      skippedCount++;
      continue;
    }
    cues.push({
      segmentId: segment.id,
      startMs,
      endMs,
      source,
      translation: cleanText(translated.get(segment.id) ?? ''),
    });
  }
  cues.sort((a, b) => a.startMs - b.startMs);
  return { cues, skippedCount };
}

function timestamp(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return [
    [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':'),
    String(ms % 1000).padStart(3, '0'),
  ].join(',');
}

export function renderSubRip(cues: readonly SubtitleCue[], format: SubtitleExportFormat): string {
  const blocks = cues.flatMap(({ startMs, endMs, source, translation }) => {
    const lines =
      format === 'source'
        ? [source]
        : !translation
          ? []
          : format === 'translation'
            ? [translation]
            : format === 'bilingual-en-zh'
              ? [source, translation]
              : [translation, source];
    return lines.length ? [[`${timestamp(startMs)} --> ${timestamp(endMs)}`, ...lines]] : [];
  });
  return blocks.length
    ? blocks.map((lines, index) => [String(index + 1), ...lines].join('\r\n')).join('\r\n\r\n') +
        '\r\n'
    : '';
}
