import type { SubtitleRegionDetection } from '@listening/contracts';

export interface SubtitleBandFrame {
  width: number;
  height: number;
  lines: readonly {
    text: string;
    confidence: number | null;
    bounds?: { left: number; right: number; top: number; bottom: number };
  }[];
}

/** Repeated horizontal text geometry, independent of the OCR engine and frame IO. */
export function detectSubtitleBand(frames: readonly SubtitleBandFrame[]): SubtitleRegionDetection {
  const bins = 128;
  const candidates = frames.map((frame) =>
    frame.lines.flatMap((line) => {
      const box = line.bounds;
      if (
        !box ||
        frame.width <= 0 ||
        frame.height <= 0 ||
        !/[a-z\u3400-\u9fff]/iu.test(line.text) ||
        (line.confidence !== null && line.confidence < 0.35)
      )
        return [];
      const normalized = {
        left: box.left / frame.width,
        right: box.right / frame.width,
        top: box.top / frame.height,
        bottom: box.bottom / frame.height,
      };
      const height = normalized.bottom - normalized.top;
      return normalized.right - normalized.left >= 0.16 && height >= 0.012 && height <= 0.12
        ? [normalized]
        : [];
    }),
  );
  const support = Array.from({ length: bins }, () => 0);
  for (const lines of candidates) {
    const occupied = new Set<number>();
    for (const line of lines)
      for (
        let bin = Math.max(0, Math.floor(line.top * bins));
        bin <= Math.min(bins - 1, Math.ceil(line.bottom * bins));
        bin++
      )
        occupied.add(bin);
    for (const bin of occupied) support[bin]!++;
  }
  const threshold = Math.max(2, Math.ceil(frames.length * 0.25));
  const bands: Array<{ start: number; end: number }> = [];
  for (let bin = 0; bin < bins; bin++) {
    if (support[bin]! < threshold) continue;
    const last = bands.at(-1);
    if (last && bin - last.end <= 5) last.end = bin;
    else bands.push({ start: bin, end: bin });
  }
  const ranked = bands
    .map((band) => {
      const overlaps = (line: { top: number; bottom: number }) =>
        line.bottom >= band.start / bins && line.top <= (band.end + 1) / bins;
      const rows = candidates.flatMap((lines) => lines.filter(overlaps));
      const present = candidates.filter((lines) => lines.some(overlaps)).length;
      const averageWidth =
        rows.reduce((sum, line) => sum + line.right - line.left, 0) / rows.length;
      return { rows, present, score: present * averageWidth };
    })
    .sort((left, right) => right.score - left.score);
  const selected = ranked[0];
  if (!selected || !selected.rows.length)
    return {
      region: null,
      confidence: 0,
      sampledFrames: frames.length,
      framesWithText: 0,
      warnings: ['取样画面中未找到稳定字幕带，请拖动画面并手动调整选区，或改用语音转写。'],
    };
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return {
    region: {
      left: clamp(Math.min(...selected.rows.map((line) => line.left)) - 0.035),
      right: clamp(Math.max(...selected.rows.map((line) => line.right)) + 0.035),
      top: clamp(Math.min(...selected.rows.map((line) => line.top)) - 0.025),
      bottom: clamp(Math.max(...selected.rows.map((line) => line.bottom)) + 0.025),
    },
    confidence: selected.present / frames.length,
    sampledFrames: frames.length,
    framesWithText: selected.present,
    warnings: ['自动选区依据取样中文字的稳定位置，请检查是否完整覆盖两行字幕。'],
  };
}
