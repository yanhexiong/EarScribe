import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { cleanLocalSubtitleFrames, mergeLocalSubtitleFrames } from './subtitle-cleanup.js';
import { normalizeSubtitleObservations } from './subtitle-observation-normalization.js';
import { deduplicateSubtitleCues } from './subtitle-deduplication.js';
import { distance } from 'fastest-levenshtein';
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (f: SubtitleOcrPreviewFrame) =>
  f.lines
    .filter((l) => l.kept && l.language === 'en')
    .map((l) => l.text)
    .join(' ');
export function observationAnalysis(
  frames: SubtitleOcrPreviewFrame[],
  endMs: number,
  stepMs = 250,
) {
  const clean = normalizeSubtitleObservations(cleanLocalSubtitleFrames(frames).frames);
  const cues = deduplicateSubtitleCues(
    mergeLocalSubtitleFrames(clean.frames, stepMs, endMs).cues,
  ).cues;
  const observations = cues.map((c) => {
    const wanted = flat(c.text);
    return [
      ...new Map(
        clean.frames
          .filter((f) => {
            if (f.atMs < c.startMs || f.atMs >= c.endMs) return false;
            const seen = flat(text(f));
            return (
              seen &&
              distance(seen, wanted) / Math.max(seen.length, wanted.length) <= 0.2 &&
              f.lines
                .filter((l) => l.kept && l.language === 'en')
                .every((l) => (l.confidence ?? 0) >= 0.8)
            );
          })
          .map((f) => [f.recognitionAtMs ?? f.atMs, f]),
      ).values(),
    ];
  });
  return { cues, observations, clean };
}
/** Supplement actual frames in the matching visual interval; never count copied evidence.
 * The 4fps timing grid remains unchanged. Sub-grid observations are explicitly evidence-only.
 */
export async function supplementSubtitleObservations(
  input: SubtitleOcrPreviewFrame[],
  endMs: number,
  recognize: (
    requests: { atMs: number; visualGroupStartMs: number }[],
  ) => Promise<SubtitleOcrPreviewFrame[]>,
  stepMs = 250,
) {
  const grid = input.filter((f) => !f.observationOnly);
  const known = new Map<number, SubtitleOcrPreviewFrame>();
  for (const f of input) if ((f.recognitionAtMs ?? f.atMs) === f.atMs) known.set(f.atMs, f);
  const groups = new Map<number, { start: number; end: number; times: number[] }>();
  for (const f of grid) {
    const id = f.visualGroupStartMs ?? f.atMs;
    const g = groups.get(id) ?? { start: f.atMs, end: f.atMs, times: [] };
    g.end = Math.min(endMs, f.atMs + stepMs);
    g.times.push(f.atMs);
    groups.set(id, g);
  }
  const weakGroups = new Set(
    [...groups.keys()].filter(
      (id) =>
        ![...known.values()].some(
          (f) =>
            f.visualGroupStartMs === id &&
            f.lines.some((l) => l.kept && l.language === 'en' && (l.confidence ?? 0) >= 0.8),
        ),
    ),
  );
  const seededOrigins = new Set([...known.keys()]);
  const rebuild = () =>
    [
      ...grid.map((f) =>
        weakGroups.has(f.visualGroupStartMs ?? f.atMs) && known.has(f.atMs)
          ? known.get(f.atMs)!
          : f,
      ),
      ...[...known.values()]
        .filter(
          (f) =>
            !seededOrigins.has(f.atMs) &&
            (!weakGroups.has(f.visualGroupStartMs ?? f.atMs) ||
              !groups.get(f.visualGroupStartMs ?? f.atMs)?.times.includes(f.atMs)),
        )
        .map((f) => ({ ...f, recognitionAtMs: f.atMs, observationOnly: true })),
    ].sort((a, b) => a.atMs - b.atMs);

  let frames = rebuild();
  const requestsMade: { atMs: number; visualGroupStartMs: number }[] = [];
  for (let pass = 0; pass < 3; pass++) {
    const { cues, observations, clean } = observationAnalysis(frames, endMs, stepMs);
    const requests = new Map<number, { atMs: number; visualGroupStartMs: number }>();
    const choose = (id: number, needed: number, lo = -Infinity, hi = Infinity) => {
      const g = groups.get(id);
      if (!g) return;
      const rawCount = [...known.values()].filter(
        (f) => f.visualGroupStartMs === id && lo <= f.atMs && f.atMs < hi,
      ).length;
      const subgrid =
        Number.isFinite(lo) && rawCount < 3
          ? g.times.flatMap((t) =>
              [
                Math.round(t + Math.min(stepMs, g.end - t) / 3),
                Math.round(t + (Math.min(stepMs, g.end - t) * 2) / 3),
              ].filter((v) => v < g.end && lo <= v && v < hi),
            )
          : [];
      const available = [...g.times, ...subgrid].filter((t) => !known.has(t) && !requests.has(t));
      // Prefer existing grid crops, spreading evidence across the interval before sub-grid frames.
      available.sort(
        (a, b) =>
          Number(!g.times.includes(a)) - Number(!g.times.includes(b)) ||
          Math.abs(a - (g.start + g.end) / 2) - Math.abs(b - (g.start + g.end) / 2),
      );
      for (const atMs of available.slice(0, needed))
        requests.set(atMs, { atMs, visualGroupStartMs: id });
    };
    for (const id of weakGroups) choose(id, groups.get(id)!.times.length);
    cues.forEach((cue, i) => {
      if (observations[i]!.length >= 3) return;
      const ids = [
        ...new Set(
          frames
            .filter((f) => cue.startMs <= f.atMs && f.atMs < cue.endMs)
            .map((f) => f.visualGroupStartMs ?? f.atMs),
        ),
      ];
      let left = 3 - observations[i]!.length;
      for (const id of ids) {
        const before = requests.size;
        choose(id, left, cue.startMs, cue.endMs);
        left -= requests.size - before;
        if (left <= 0) break;
      }
    });
    // An all-empty group bracketed by the same caption needs real observations before recovery.
    for (const [id, g] of groups) {
      if (g.end - g.start > 2250) continue;
      const within = clean.frames.filter((f) => f.visualGroupStartMs === id);
      if (within.some((f) => text(f))) continue;
      const before = clean.frames.findLast((f) => f.atMs < g.start && !f.observationOnly);
      const after = clean.frames.find((f) => f.atMs >= g.end && !f.observationOnly);
      if (
        before &&
        after &&
        text(before).split(/\s+/).length >= 3 &&
        flat(text(before)) === flat(text(after))
      )
        choose(id, 3);
    }
    if (!requests.size) break;
    const planned = [...requests.values()].sort((a, b) => a.atMs - b.atMs);
    const extra = await recognize(planned);
    if (extra.length !== planned.length || extra.some((f, i) => f.atMs !== planned[i]!.atMs))
      throw new Error('Supplemental OCR timestamps do not match requested observations');
    extra.forEach((f, i) =>
      known.set(f.atMs, {
        ...f,
        recognitionAtMs: f.atMs,
        visualGroupStartMs: planned[i]!.visualGroupStartMs,
      }),
    );
    requestsMade.push(...planned);
    frames = rebuild();
  }
  const report = observationAnalysis(frames, endMs, stepMs);
  return {
    frames,
    requests: requestsMade,
    counts: report.observations.map((o) => o.length),
    insufficient: report.cues.flatMap((c, i) =>
      report.observations[i]!.length < 3
        ? [{ ...c, observations: report.observations[i]!.length }]
        : [],
    ),
  };
}
