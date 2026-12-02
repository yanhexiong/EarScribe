import { removeEnglishCtcEmissionsForMedia } from '@listening/materials';
import { removeVideo } from './video-picture.js';
import type { DeleteMaterialResult, MaterialDeletionImpact } from '@listening/contracts';
import type { Runtime } from './runtime.js';

export interface MaterialDeletionPreview extends MaterialDeletionImpact {
  activeTaskCount: number;
  queuedTaskCount: number;
  runningTaskCount: number;
}

export interface RuntimeDeleteMaterialResult extends DeleteMaterialResult {
  cancelledTaskIds: string[];
  mediaRemoved: false;
}

export function previewMaterialDeletion(
  runtime: Runtime,
  materialId: string,
): MaterialDeletionPreview {
  const impact = runtime.app.previewMaterialDeletion(materialId);
  const activeTasks = relatedActiveTasks(runtime, materialId);
  return {
    ...impact,
    activeTaskCount: activeTasks.length,
    queuedTaskCount: activeTasks.filter((job) => job.status === 'queued').length,
    runningTaskCount: activeTasks.filter((job) => job.status === 'running').length,
  };
}

/** Cancels material jobs and writes the tombstone in one SQLite transaction. */
export function deleteMaterial(runtime: Runtime, materialId: string): RuntimeDeleteMaterialResult {
  return runtime.store.transaction(() => {
    const cancelledTaskIds: string[] = [];
    for (const job of relatedActiveTasks(runtime, materialId)) {
      runtime.jobs.cancel(job.id);
      cancelledTaskIds.push(job.id);
    }
    const mediaId = runtime.store
      .read({ aggregate: 'material', id: materialId })
      .materials.find((material) => material.id === materialId)?.mediaId;
    const deleted = runtime.app.deleteMaterial(materialId);
    if (mediaId) removeEnglishCtcEmissionsForMedia(runtime.dir, mediaId);
    removeVideo(runtime, materialId);
    return {
      ...deleted,
      cancelledTaskIds,
      mediaRemoved: false,
    };
  });
}

function relatedActiveTasks(runtime: Runtime, materialId: string) {
  return runtime.jobs
    .list()
    .filter(
      (job) =>
        job.input.materialId === materialId &&
        (job.status === 'queued' || job.status === 'running'),
    );
}
