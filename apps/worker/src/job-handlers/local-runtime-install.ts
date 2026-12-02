import type { JobHandler } from '../job-handler.js';
import { jobAbortScope } from '../job-abort-scope.js';
import { installLocalInferenceRuntime } from '../local-runtime-install.js';
import { join } from 'node:path';
import { inferenceRuntimeDirectory } from '@listening/platform';
import {
  componentRoot,
  managedComponentPath,
  readLocalPythonIndex,
  withLocalInferenceSlot,
  createDownloadFetch,
  downloadProxyEnvironments,
  readNetworkProxySettings,
  localRuntimeInstallSchema,
  supportedRuntimePlatform,
} from '@listening/runtime';

export const runLocalRuntimeInstall: JobHandler = async (context) => {
  const { runtime, job } = context;
  const { profile } = localRuntimeInstallSchema.parse(job.input);
  if (!supportedRuntimePlatform(profile)) throw new Error('此运行环境不支持当前系统。');
  const scope = jobAbortScope(runtime, job);
  const network = createDownloadFetch(readNetworkProxySettings(runtime.dir));
  try {
    return await withLocalInferenceSlot(
      runtime,
      job,
      scope.signal,
      async (signal) => {
        if (process.env.LISTENING_DESKTOP === '1') {
          const root = await componentRoot(runtime.dir);
          for (const target of [
            inferenceRuntimeDirectory(profile),
            join(root, '.cache', 'uv'),
            join(root, '.python'),
          ]) {
            await managedComponentPath(runtime.dir, target);
          }
        }
        const pythonIndex = await readLocalPythonIndex(runtime.dir);
        const [[environment, ...fallbackEnvironments], pythonBootstrapEnvironments] =
          await Promise.all([
            downloadProxyEnvironments(runtime.dir, pythonIndex ?? 'https://pypi.org/simple'),
            downloadProxyEnvironments(
              runtime.dir,
              'https://github.com/astral-sh/python-build-standalone',
            ),
          ]);
        return installLocalInferenceRuntime({
          profile,
          dataDir: runtime.dir,
          pythonIndex,
          environment,
          fallbackEnvironments,
          pythonBootstrapEnvironments,
          request: network.fetch,
          signal,
          progress: (key, label, patch) => context.progress(key, label, patch),
        });
      },
      () =>
        context.progress('local-inference-slot', '排队中', {
          detail: '等待其他本地识别任务结束。',
        }),
    );
  } finally {
    scope.close();
    await network.close();
  }
};
