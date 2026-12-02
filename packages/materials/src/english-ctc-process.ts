import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function runCtcProcess(
  command: string,
  args: string[],
  input: unknown,
  options: {
    signal?: AbortSignal;
    progress?: (label: string, completed?: number, total?: number) => void;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<any> {
  if (options.signal?.aborted)
    throw Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...options.env,
        PYTHONIOENCODING: 'utf-8',
        MALLOC_ARENA_MAX: '2',
        OPENBLAS_NUM_THREADS: '1',
      },
      windowsHide: true,
    });
    let result: unknown;
    let errorText = '';
    let bytes = 0;
    let failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    const onAbort = () =>
      stop(Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' }));
    const timer = setTimeout(
      () => stop(new Error('英文 CTC 执行超时')),
      options.timeoutMs ?? 15 * 60000,
    );
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(
        error.code === 'ENOENT'
          ? new Error('英文对齐运行环境缺失，请在应用中安装本地运行环境后重试。')
          : error,
      );
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errorText = (errorText + chunk.toString()).slice(-2048);
    });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      bytes += Buffer.byteLength(line);
      if (bytes > 24 * 1024 * 1024) return stop(new Error('英文 CTC 输出过大'));
      try {
        const data = JSON.parse(line);
        if (typeof data.progress === 'string')
          options.progress?.(
            data.progress,
            Number.isFinite(data.completed) ? data.completed : undefined,
            Number.isFinite(data.total) ? data.total : undefined,
          );
        if (data.result) result = data.result;
        if (data.error) errorText = String(data.error).slice(0, 2048);
      } catch {
        /* Export tool may print informational non-JSON output. */
      }
    });
    child.on('close', (code) => {
      cleanup();
      lines.close();
      if (failure) reject(failure);
      else if (code !== 0)
        reject(
          new Error(
            `英文 CTC 依赖或运行失败（${code}）：${errorText}${/ModuleNotFoundError|ImportError/.test(errorText) ? '；请在应用中安装本地运行环境后重试。' : ''}`,
          ),
        );
      else resolveResult(result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input == null ? '' : JSON.stringify(input));
    if (options.signal?.aborted) onAbort();
  });
}
