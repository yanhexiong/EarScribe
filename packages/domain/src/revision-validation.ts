import type { Material, MaterialRevision, NewSegmentInput, Segment } from '@listening/contracts';
import { clozeReadinessIssues } from '@listening/contracts';
import { invalid } from './errors.js';

export function validateRevisionForPublish(
  material: Material,
  revision: MaterialRevision,
  segments: readonly Segment[],
): void {
  if (material.mediaId === null || material.durationMs === null || material.durationMs <= 0) {
    invalid('An audio asset with a known positive duration is required before publishing', {
      entity: 'material',
      entityId: material.id,
    });
  }
  if (segments.length === 0)
    invalid('At least one audio segment is required before publishing', {
      entity: 'material_revision',
      entityId: revision.id,
    });
  for (const segment of segments.filter((entry) => !entry.excludedFromExercises)) {
    if (segment.alignmentStatus === 'needs_review' || segment.alignmentStatus === 'unmatched') {
      invalid('Unresolved audio alignment must be fixed or excluded before publishing', {
        entity: 'segment',
        entityId: segment.id,
      });
    }
    if (
      segment.timeStartMs === null ||
      segment.timeEndMs === null ||
      segment.timeStartMs < 0 ||
      segment.timeEndMs <= segment.timeStartMs ||
      segment.timeEndMs > material.durationMs!
    ) {
      invalid('A segment must have a valid absolute audio interval before publishing', {
        entity: 'segment',
        entityId: segment.id,
      });
    }
  }
  const issues = clozeReadinessIssues(
    material,
    [...segments].sort((a, b) => a.ordinal - b.ordinal),
  );
  if (issues.length)
    invalid(issues[0]!.message, { entity: 'material_revision', entityId: revision.id });
}

export function validateSegments(
  correctedText: string,
  segments: readonly NewSegmentInput[],
  durationMs?: number | null,
): void {
  let previousStart = -1;
  for (const [index, segment] of segments.entries()) {
    const ps = segment.playbackStartMs,
      pe = segment.playbackEndMs;
    if (
      (ps != null || pe != null) &&
      (ps == null ||
        pe == null ||
        !Number.isInteger(ps) ||
        !Number.isInteger(pe) ||
        ps < 0 ||
        pe <= ps ||
        (durationMs != null && pe > durationMs) ||
        segment.timeStartMs == null ||
        segment.timeEndMs == null ||
        segment.timingCleared ||
        ps > segment.timeStartMs ||
        pe < segment.timeEndMs)
    )
      invalid('Playback range must contain the editor interval and remain inside the media', {
        entity: 'segment',
        field: String(index),
      });
    const previous = segments[index - 1];
    if (
      previous &&
      (ps != null || previous.playbackStartMs != null) &&
      (previous.playbackEndMs ?? previous.timeEndMs ?? 0) -
        (ps ?? segment.timeStartMs ?? Infinity) >
        250
    )
      invalid('Adjacent playback ranges may overlap by at most 250 ms', {
        entity: 'segment',
        field: String(index),
      });
    if (
      segment.metadata &&
      (!segment.metadata.key.trim() ||
        segment.metadata.key.length > 80 ||
        !segment.metadata.ruleId.trim() ||
        !Number.isInteger(segment.metadata.ruleVersion) ||
        segment.metadata.ruleVersion < 1)
    )
      invalid('Metadata must identify its field and processing rule version', {
        entity: 'segment',
        field: String(index),
      });
    if (
      !Number.isInteger(segment.textStartOffset) ||
      !Number.isInteger(segment.textEndOffset) ||
      segment.textStartOffset < 0 ||
      segment.textEndOffset <= segment.textStartOffset ||
      segment.textEndOffset > correctedText.length
    ) {
      invalid('Segment text range must be a non-empty UTF-16 range inside corrected text', {
        entity: 'segment',
        field: String(index),
      });
    }
    if (segment.textStartOffset < previousStart)
      invalid('Segments must be ordered by text offset', {
        entity: 'segment',
        field: String(index),
      });
    if (correctedText.slice(segment.textStartOffset, segment.textEndOffset) !== segment.text) {
      invalid('Segment text must exactly match its source text range', {
        entity: 'segment',
        field: String(index),
      });
    }
    if (
      segment.timeStartMs !== undefined &&
      segment.timeStartMs !== null &&
      (!Number.isInteger(segment.timeStartMs) || segment.timeStartMs < 0)
    )
      invalid('Segment start time must be a non-negative integer', {
        entity: 'segment',
        field: String(index),
      });
    if (
      segment.timeEndMs !== undefined &&
      segment.timeEndMs !== null &&
      (!Number.isInteger(segment.timeEndMs) || segment.timeEndMs < 0)
    )
      invalid('Segment end time must be a non-negative integer', {
        entity: 'segment',
        field: String(index),
      });
    if (
      segment.timeStartMs != null &&
      segment.timeEndMs != null &&
      segment.timeEndMs <= segment.timeStartMs
    )
      invalid('Segment audio interval must have a positive duration', {
        entity: 'segment',
        field: String(index),
      });
    if (segment.timingCleared && (segment.timeStartMs != null || segment.timeEndMs != null))
      invalid('A deliberately cleared segment cannot have an audio time range', {
        entity: 'segment',
        field: String(index),
      });
    previousStart = segment.textStartOffset;
  }
}

export function validateMediaDuration(durationMs: number | null): void {
  if (durationMs !== null && (!Number.isFinite(durationMs) || durationMs <= 0))
    invalid('Media duration must be positive', { field: 'durationMs' });
}

export function requiredText(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    invalid(`${field} cannot be empty`, { field });
  return value.trim();
}
