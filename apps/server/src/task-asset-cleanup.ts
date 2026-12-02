import {
  deleteExport,
  releaseImportAssetsForTask,
  type Job,
  type Runtime,
} from '@listening/runtime';

export async function deleteTaskAssets(runtime: Runtime, task: Job): Promise<void> {
  await releaseImportAssetsForTask(runtime, task);
  if (
    task.type === 'library_export' &&
    typeof task.input.exportId === 'string' &&
    runtime.store.get('exports', task.input.exportId)
  )
    await deleteExport(runtime, task.input.exportId);
}
