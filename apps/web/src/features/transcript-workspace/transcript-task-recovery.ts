import type { TaskSummary } from '@listening/contracts';

export function latestCompletedTranscriptTask(
  tasks: readonly TaskSummary[],
  materialId: string,
  currentRevisionId: string | null,
  dismissedTaskId: string | null,
): TaskSummary | null {
  const latest = tasks
    .filter(
      (task) =>
        (task.type === 'subtitle_ocr' ||
          task.type === 'local_transcribe' ||
          (task.type === 'align' && task.inputSummary.transcribe === true)) &&
        ['succeeded', 'needs_review'].includes(task.status) &&
        (task.inputSummary.materialId ?? task.outputSummary?.fields?.materialId) === materialId,
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  if (!latest || latest.id === dismissedTaskId) return null;
  const revisionId = latest.outputSummary?.fields?.revisionId;
  if (typeof revisionId !== 'string' || revisionId === currentRevisionId) return null;
  return latest;
}
