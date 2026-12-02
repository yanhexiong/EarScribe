/**
 * Display helpers for the processing evidence a subtitle OCR job stores in its checkpoints
 * (FE-17 local cleanup, FE-23/FE-27 deduplication, FE-31 word votes) and for the FE-10
 * boundary padding setting. Every field is parsed defensively: old or unknown shapes are
 * skipped instead of throwing. The evidence explains automatic edits; it never confirms text.
 */

export interface EvidenceItem {
  /** Formatted time or time range. */
  time: string;
  text: string;
}

export interface EvidenceGroup {
  key: string;
  label: string;
  count: number;
  /** At most `maxItems` entries. */
  items: EvidenceItem[];
  /** Entries that were counted but not listed. */
  more: number;
}

export interface EvidenceSection {
  id: 'cleanup' | 'deduplication' | 'wordVotes';
  title: string;
  groups: EvidenceGroup[];
}

export const maxEvidenceItems = 20;
const maxTextLength = 120;

const removedLabels: Record<string, string> = {
  small_background_text: '小号背景文字',
  url_overlay: '网址/水印',
  unsupported_short_fragment: '无依据的短碎片',
  isolated_unknown_fragment: '孤立的无法识别碎片',
  off_centre_background: '偏离字幕中轴的背景文字',
  off_centre_affix: '偏离字幕中轴的前后缀',
  outside_bilingual_caption_band: '字幕双语区域之外的背景文字',
};

const deduplicationLabels: Record<string, string> = {
  same_text: '相同文字',
  near_text: '相似识别',
  contained_text: '包含关系',
  rolling_overlap: '滚动重叠',
  transient_fragment: '短暂识别残片',
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function milliseconds(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/gu, ' ').trim();
  if (!clean) return null;
  return clean.length > maxTextLength ? clean.slice(0, maxTextLength) + '…' : clean;
}

/** `mm:ss.s`, truncated (not rounded) so a time never reads later than it is. */
export function formatEvidenceTime(ms: number) {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths % 600) / 10;
  return String(minutes).padStart(2, '0') + ':' + (seconds < 10 ? '0' : '') + seconds.toFixed(1);
}

export function formatEvidenceRange(startMs: number, endMs: number | null) {
  const start = formatEvidenceTime(startMs);
  return endMs == null || endMs <= startMs ? start : start + '–' + formatEvidenceTime(endMs);
}

/** `before` may be a single string or a list of the merged cue texts. */
function beforeText(value: unknown) {
  if (typeof value === 'string') return text(value);
  if (!Array.isArray(value)) return null;
  const parts = value.map(text).filter((part): part is string => part !== null);
  return parts.length ? parts.join(' ｜ ') : null;
}

interface Entry {
  key: string;
  startMs: number;
  item: EvidenceItem;
}

function entries(value: unknown, read: (entry: Record<string, unknown>) => Entry | null) {
  if (!Array.isArray(value)) return [];
  const result: Entry[] = [];
  for (const raw of value) {
    const entry = record(raw);
    const parsed = entry ? read(entry) : null;
    if (parsed) result.push(parsed);
  }
  return result;
}

function group(
  key: string,
  label: string,
  list: Entry[],
  limit = maxEvidenceItems,
): EvidenceGroup | null {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a.startMs - b.startMs);
  return {
    key,
    label,
    count: list.length,
    items: sorted.slice(0, limit).map((entry) => entry.item),
    more: Math.max(0, sorted.length - limit),
  };
}

function groupBy(list: Entry[], labels: Record<string, string>, limit?: number) {
  const keys = [...new Set(list.map((entry) => entry.key))];
  // Known reasons keep their documented order; unknown ones follow, shown raw.
  const known = Object.keys(labels).filter((key) => keys.includes(key));
  const unknown = keys.filter((key) => !(key in labels));
  return [...known, ...unknown]
    .map((key) =>
      group(
        key,
        labels[key] ?? key,
        list.filter((entry) => entry.key === key),
        limit,
      ),
    )
    .filter((entry): entry is EvidenceGroup => entry !== null);
}

function versionStarts(value: Record<string, unknown>, prefix: string) {
  return typeof value.version === 'string' && value.version.startsWith(prefix);
}

function cleanupSection(value: unknown, limit: number): EvidenceSection | null {
  const data = record(value);
  if (!data || !versionStarts(data, 'local-cleanup-')) return null;
  const removed = entries(data.removed, (entry) => {
    const at = milliseconds(entry.atMs);
    const original = text(entry.text);
    if (at === null || !original) return null;
    const reason = typeof entry.reason === 'string' && entry.reason ? entry.reason : 'unknown';
    return { key: reason, startMs: at, item: { time: formatEvidenceTime(at), text: original } };
  });
  const repairs = entries(data.repairs, (entry) => {
    const at = milliseconds(entry.atMs);
    const original = text(entry.original);
    const replacement = text(entry.replacement);
    if (at === null || !original || !replacement) return null;
    return {
      key: 'repair',
      startMs: at,
      item: { time: formatEvidenceTime(at), text: original + ' → ' + replacement },
    };
  });
  const merged = milliseconds(data.mergedVariants);
  const groups = [
    ...groupBy(removed, { ...removedLabels, unknown: '其他过滤' }, limit),
    group('repair', '短时识别修复', repairs, limit),
    merged
      ? { key: 'merged', label: '归并的重复识别', count: Math.floor(merged), items: [], more: 0 }
      : null,
  ].filter((entry): entry is EvidenceGroup => entry !== null);
  return groups.length ? { id: 'cleanup', title: '画面文字清洗', groups } : null;
}

function deduplicationSection(value: unknown, limit: number): EvidenceSection | null {
  const data = record(value);
  if (!data || !versionStarts(data, 'temporal-')) return null;
  const changes = entries(data.changes, (entry) => {
    const start = milliseconds(entry.startMs);
    const before = beforeText(entry.before);
    const after = text(entry.after);
    if (start === null || !before || !after) return null;
    const reason = typeof entry.reason === 'string' && entry.reason ? entry.reason : 'unknown';
    return {
      key: reason,
      startMs: start,
      item: {
        time: formatEvidenceRange(start, milliseconds(entry.endMs)),
        text: before + ' → ' + after,
      },
    };
  });
  const groups = groupBy(changes, { ...deduplicationLabels, unknown: '其他合并' }, limit);
  return groups.length ? { id: 'deduplication', title: '重复字幕合并', groups } : null;
}

function wordVotesSection(value: unknown, limit: number): EvidenceSection | null {
  const data = record(value);
  if (!data || !versionStarts(data, 'word-')) return null;
  const changes = entries(data.changes, (entry) => {
    const start = milliseconds(entry.startMs);
    const before = beforeText(entry.before);
    const after = text(entry.after);
    if (start === null || !before || !after) return null;
    return {
      key: 'vote',
      startMs: start,
      item: {
        time: formatEvidenceRange(start, milliseconds(entry.endMs)),
        text: before + ' → ' + after,
      },
    };
  });
  const result = group('vote', '跨帧词级投票改动', changes, limit);
  return result ? { id: 'wordVotes', title: '同字幕多帧词级投票', groups: [result] } : null;
}

/** Evidence sections present in a task's checkpoints, in display order; empty when none. */
export function parseOcrEvidence(
  checkpoints: unknown,
  limit = maxEvidenceItems,
): EvidenceSection[] {
  const data = record(checkpoints);
  if (!data) return [];
  return [
    cleanupSection(data.ocrCleanup, limit),
    deduplicationSection(data.subtitleDeduplication, limit),
    wordVotesSection(data.subtitleWordVotes, limit),
  ].filter((section): section is EvidenceSection => section !== null);
}

export function evidenceTotal(sections: EvidenceSection[]) {
  return sections.reduce(
    (sum, section) => sum + section.groups.reduce((inner, entry) => inner + entry.count, 0),
    0,
  );
}

/** First 12 hex characters of the aligned model's SHA-256, or null for missing/odd values. */
export function shortModelSha(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{12,}$/iu.test(value)
    ? value.slice(0, 12).toLowerCase()
    : null;
}

/* ---------- FE-10 boundary padding ---------- */

export const defaultBoundaryPadding = { startMs: 80, endMs: 120 } as const;
export const maxBoundaryPaddingMs = 500;

/** A whole number of milliseconds in 0–500, or null when the text is not one. */
export function parsePaddingMs(value: string) {
  if (!/^\d{1,3}$/u.test(value.trim())) return null;
  const parsed = Number(value);
  return parsed <= maxBoundaryPaddingMs ? parsed : null;
}

/**
 * Task input value for the two padding fields: undefined while both match the backend default
 * (so the backend decides), null when either is not a valid 0–500 integer.
 */
export function boundaryPaddingInput(startText: string, endText: string) {
  const startMs = parsePaddingMs(startText);
  const endMs = parsePaddingMs(endText);
  if (startMs === null || endMs === null) return null;
  return startMs === defaultBoundaryPadding.startMs && endMs === defaultBoundaryPadding.endMs
    ? undefined
    : { startMs, endMs };
}
