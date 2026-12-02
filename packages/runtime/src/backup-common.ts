import type JSZip from 'jszip';

export type CancellableZipStream = JSZip.JSZipStreamHelper<Buffer> & {
  _worker: { error(error: Error): boolean };
};

export type StreamableZipEntry = JSZip.JSZipObject & {
  internalStream(type: 'nodebuffer'): CancellableZipStream;
};

export function safeBackupName(value: string): boolean {
  return (
    typeof value === 'string' &&
    value === value.split(/[\\/]/u).at(-1) &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value)
  );
}

export function checkBackupSignal(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('操作已取消');
    error.name = 'AbortError';
    throw error;
  }
}

export function collectZipStream(
  stream: CancellableZipStream,
  signal?: AbortSignal,
): Promise<Buffer> {
  checkBackupSignal(signal);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error, bytes?: Buffer) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(bytes!);
    };
    const abort = () => stream._worker.error(cancellationError());

    stream
      .on('data', (chunk) => {
        if (signal?.aborted) {
          abort();
          return;
        }
        chunks.push(Buffer.from(chunk));
      })
      .on('error', (error) => finish(error))
      .on('end', () => {
        if (signal?.aborted) finish(cancellationError());
        else finish(undefined, Buffer.concat(chunks));
      });

    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    stream.resume();
  });
}

export async function yieldToBackupEventLoop(signal?: AbortSignal): Promise<void> {
  checkBackupSignal(signal);
  await new Promise<void>((resolve) => setImmediate(resolve));
  checkBackupSignal(signal);
}

function cancellationError(): Error {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}
