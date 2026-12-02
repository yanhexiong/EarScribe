import { createRuntime, type Runtime } from '@listening/runtime';

/** Runs disposable projections synchronously so API/worker fixtures begin with ready read models. */
export function drainDerivedDataForTest(runtime: Runtime): void {
  for (let batchNumber = 0; batchNumber < 10000; batchNumber += 1) {
    const pending = runtime.store.readTransaction(() =>
      runtime.derivedRegistry.status(runtime.store.db).some((status) => status.state !== 'ready'),
    );
    if (!pending) {
      for (const task of runtime.jobs.listSummaries())
        if (task.type === 'derived_rebuild' && task.status === 'queued')
          runtime.store.remove('jobs', task.id);
      return;
    }
    runtime.store.transaction(() => runtime.derivedRegistry.runBatch(runtime.store.db, 1000));
  }
  throw new Error('测试派生数据重建未能在批次限制内完成');
}

export async function createRuntimeForTest(dir: string): Promise<Runtime> {
  const runtime = await createRuntime(dir);
  drainDerivedDataForTest(runtime);
  return runtime;
}
