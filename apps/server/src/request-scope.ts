import type { FastifyReply, FastifyRequest } from 'fastify';
import { addAbortSignal, type Readable } from 'node:stream';

export class RequestStopped extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RequestScopePolicy {
  uploadTimeoutMs?: number;
  processingTimeoutMs?: number;
}

interface RequestScope {
  signal: AbortSignal;
  beginProcessing(): void;
  commit(): void;
  close(): void;
}

const scopes = new WeakMap<FastifyRequest, RequestScope>();

/** Response close also covers a browser cancelling after its request body was received. */
export function openRequestScope(
  request: FastifyRequest,
  reply: FastifyReply,
  policy: RequestScopePolicy = {},
) {
  const controller = new AbortController();
  let phase: 'upload' | 'processing' = policy.uploadTimeoutMs ? 'upload' : 'processing';
  let committed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearDeadline = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const cancel = (reason: RequestStopped) => {
    if (!committed && !controller.signal.aborted) controller.abort(reason);
  };
  const armDeadline = (timeoutMs: number | undefined) => {
    clearDeadline();
    if (timeoutMs === undefined) return;
    timer = setTimeout(() => {
      const uploading = phase === 'upload';
      cancel(
        new RequestStopped(
          504,
          uploading ? 'upload_timeout' : 'operation_timeout',
          uploading
            ? `上传超过 ${Math.round(timeoutMs / 1000)} 秒，已停止。请检查连接后重新上传。`
            : `处理超过 ${Math.round(timeoutMs / 1000)} 秒，已停止。请稍后重试或缩小处理范围。`,
        ),
      );
    }, timeoutMs);
    timer.unref();
  };
  const scope: RequestScope = {
    signal: controller.signal,
    beginProcessing() {
      if (committed || phase === 'processing') return;
      controller.signal.throwIfAborted();
      phase = 'processing';
      armDeadline(policy.processingTimeoutMs);
    },
    commit() {
      if (committed) return;
      committed = true;
      clearDeadline();
    },
    close() {
      clearDeadline();
      request.raw.off('close', requestClosed);
      reply.raw.off('close', responseClosed);
      scopes.delete(request);
    },
  };
  const requestClosed = () => {
    if (!request.raw.complete && !committed)
      cancel(new RequestStopped(408, 'request_cancelled', '操作已取消，可重新尝试。'));
  };
  const responseClosed = () => {
    if (!reply.raw.writableFinished && !committed)
      cancel(new RequestStopped(408, 'request_cancelled', '操作已取消，可重新尝试。'));
  };
  request.raw.on('close', requestClosed);
  reply.raw.on('close', responseClosed);
  scopes.set(request, scope);
  if (request.raw.aborted || reply.raw.destroyed)
    cancel(new RequestStopped(408, 'request_cancelled', '操作已取消，可重新尝试。'));
  armDeadline(phase === 'upload' ? policy.uploadTimeoutMs : policy.processingTimeoutMs);
  return scope;
}

export function requestSignal(request: FastifyRequest): AbortSignal {
  const scope = scopes.get(request);
  if (!scope) throw new Error('Missing request cancellation scope');
  return scope.signal;
}

export function beginRequestProcessing(request: FastifyRequest): void {
  const scope = scopes.get(request);
  if (!scope) throw new Error('Missing request cancellation scope');
  scope.beginProcessing();
}

export function markRequestCommitted(request: FastifyRequest): void {
  const scope = scopes.get(request);
  if (!scope) throw new Error('Missing request cancellation scope');
  scope.commit();
}

export async function readUpload(
  file: Readable & { truncated?: boolean },
  signal: AbortSignal,
  maxBytes = 50 * 1024 * 1024,
): Promise<Buffer> {
  signal.throwIfAborted();
  addAbortSignal(signal, file);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of file) {
    signal.throwIfAborted();
    size += chunk.length;
    if (size > maxBytes)
      throw new RequestStopped(413, 'upload_too_large', '上传文件超过大小上限，请缩小文件后重试。');
    chunks.push(Buffer.from(chunk));
  }
  signal.throwIfAborted();
  if (file.truncated)
    throw new RequestStopped(413, 'upload_too_large', '上传文件超过大小上限，请缩小文件后重试。');
  return Buffer.concat(chunks);
}
