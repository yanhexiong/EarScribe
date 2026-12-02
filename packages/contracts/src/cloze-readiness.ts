export interface ClozeReadinessMaterial {
  mediaId: string | null;
  durationMs: number | null;
}

export interface ClozeReadinessSegment {
  id: string;
  text: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
  alignmentStatus: string;
  excludedFromExercises: boolean;
  metadata?: unknown;
}

export interface ClozeReadinessIssue {
  segmentId: string | null;
  message: string;
}

/** A saved draft is not a user-confirmed transcript. All cloze entry points use this gate. */
export function clozeStageIssues(
  material: ClozeReadinessMaterial,
  revision: { status: string } | null,
  segments: readonly ClozeReadinessSegment[],
): ClozeReadinessIssue[] {
  const issues = clozeReadinessIssues(material, segments);
  if (revision?.status !== 'ready') {
    issues.push({
      segmentId: null,
      message: '请在第一阶段点击“完成校对，进入挖空”，确认文稿与音频。',
    });
  }
  return issues;
}

export function clozeReadinessIssues(
  material: ClozeReadinessMaterial,
  segments: readonly ClozeReadinessSegment[],
): ClozeReadinessIssue[] {
  const issues: ClozeReadinessIssue[] = [];
  const hasDuration = Number.isFinite(material.durationMs) && material.durationMs! > 0;
  if (!material.mediaId?.trim() || !hasDuration) {
    issues.push({ segmentId: null, message: '请先添加有效音频并确认音频时长。' });
  }

  const bodySegments = segments.filter(
    (segment) => !segment.excludedFromExercises && !segment.metadata,
  );
  if (!bodySegments.length) {
    issues.push({ segmentId: null, message: '没有可用于挖空的正文片段。' });
  }

  let previousRange: { startMs: number; endMs: number } | null = null;
  for (const segment of bodySegments) {
    if (!segment.text.trim()) {
      issues.push({ segmentId: segment.id, message: '正文片段不能为空。' });
    }

    const startMs = segment.timeStartMs;
    const endMs = segment.timeEndMs;
    const hasValidRangeShape =
      Number.isFinite(startMs) && Number.isFinite(endMs) && startMs! >= 0 && endMs! > startMs!;
    const isWithinDuration = !hasDuration || endMs! <= material.durationMs!;
    if (!hasValidRangeShape || !isWithinDuration) {
      issues.push({
        segmentId: segment.id,
        message: '正文片段必须有完整、有效且位于音频范围内的时间定位。',
      });
    }

    if (!['aligned', 'manual'].includes(segment.alignmentStatus)) {
      issues.push({ segmentId: segment.id, message: '正文片段的音文定位尚未确认。' });
    }

    if (hasValidRangeShape) {
      if (previousRange && startMs! < previousRange.endMs) {
        issues.push({
          segmentId: segment.id,
          message: '正文片段的音频定位必须按原文顺序排列且互不重叠。',
        });
      }
      previousRange = { startMs: startMs!, endMs: endMs! };
    }
  }

  return issues;
}
