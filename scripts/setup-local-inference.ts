import { installLocalInferenceRuntime } from '../apps/worker/src/local-runtime-install.js';

const indexArgument = process.argv.indexOf('--index-url');
const pythonIndex = indexArgument >= 0 ? process.argv[indexArgument + 1] : null;
if (indexArgument >= 0 && (!pythonIndex || !/^https?:\/\//iu.test(pythonIndex))) {
  console.error('--index-url 必须是 HTTP 或 HTTPS 地址。');
  process.exitCode = 2;
} else {
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => controller.abort(new Error('安装已取消')));

  await installLocalInferenceRuntime({
    pythonIndex: pythonIndex ?? null,
    signal: controller.signal,
    progress: (_key, label, patch) => {
      const suffix = patch?.detail ? `：${patch.detail}` : '';
      console.log(`${patch?.status === 'completed' ? '✓' : '…'} ${label}${suffix}`);
    },
  })
    .then(() => console.log('本地语音与字幕识别运行环境已就绪。'))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : '本地运行环境安装失败。');
      process.exitCode = 1;
    });
}
