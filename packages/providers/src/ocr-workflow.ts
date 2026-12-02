import { ProviderError } from './types.js';
import { markdownFromZip, markdownPlaintext } from './ocr-archive.js';
import type {
  DocumentOcrInput,
  DocumentOcrOptions,
  DocumentOcrPort,
  DocumentOcrResult,
  MineruOcrConfig,
  MineruOcrProviderOptions,
  OcrTaskRef,
} from './ocr.js';
import {
  validateMineruOcrWorkflowConfig,
  type MineruOcrWorkflowConfig,
} from './ocr-workflow-config.js';

const MAX_JSON_BYTES = 2 * 1024 * 1024;

type FetchResponse = Pick<Response, 'ok' | 'status' | 'headers' | 'body'>;
type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;
type ApiEnvelope = { code?: unknown; msg?: unknown; trace_id?: unknown; data?: unknown };
type MineruTaskRef = OcrTaskRef &
  (
    | { mode: 'url'; taskId: string; modelVersion?: string }
    | {
        mode: 'upload';
        batchId: string;
        uploadUrl: string;
        fileName: string;
        uploadStarted: boolean;
        uploadComplete: boolean;
        modelVersion?: string;
      }
  );

type CompletedTask = { zipUrl: string; dataId: string | null; fileName: string | null };

function safeProviderMessage(value: unknown, apiKey: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const compact = value
    .replaceAll(apiKey, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return compact.slice(0, 600) || null;
}

function messageFrom(payload: unknown, apiKey: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  for (const key of ['msg', 'message', 'err_msg']) {
    const message = safeProviderMessage(record[key], apiKey);
    if (message) return message;
  }
  return null;
}

function requestError(error: unknown, signal: AbortSignal, apiKey: string): ProviderError {
  if (error instanceof ProviderError) return error;
  if (signal.aborted) {
    const reason = signal.reason;
    if (reason instanceof DOMException && reason.name === 'TimeoutError')
      return new ProviderError('timeout', 'OCR operation timed out.', { retryable: true });
    return new ProviderError(
      'network',
      'OCR operation was cancelled locally; a remote task may still be running.',
      { retryable: true },
    );
  }
  const raw = error instanceof Error ? error.message : 'request failed';
  const message = safeProviderMessage(raw, apiKey) ?? 'request failed';
  return new ProviderError('network', `OCR service could not be reached: ${message}`, {
    retryable: true,
    cause: error,
  });
}

function operationSignal(timeoutMs: number, inputSignal?: AbortSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return {
    signal: inputSignal ? AbortSignal.any([inputSignal, timeoutSignal]) : timeoutSignal,
  };
}

function endpoint(baseUrl: URL, path: string): string {
  return new URL(path.replace(/^\/+/, ''), baseUrl).toString();
}

async function readBounded(response: FetchResponse, limit: number): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > limit) {
    await response.body?.cancel();
    throw new ProviderError('invalid_response', 'OCR response exceeded the configured size limit.');
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new ProviderError(
          'invalid_response',
          'OCR response exceeded the configured size limit.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readJson(response: FetchResponse): Promise<unknown> {
  const bytes = await readBounded(response, MAX_JSON_BYTES);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch (error) {
    throw new ProviderError('invalid_response', 'OCR service returned unreadable JSON.', {
      cause: error,
    });
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new ProviderError('invalid_response', `OCR service returned invalid ${label}.`);
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || !value.trim())
    throw new ProviderError('invalid_response', `OCR service returned invalid ${label}.`);
  return value;
}

function traceIdFrom(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const traceId = (payload as { trace_id?: unknown }).trace_id;
  return typeof traceId === 'string' ? traceId.slice(0, 200) : null;
}

function assertHttpsUrl(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderError('invalid_response', `OCR service returned an invalid ${label} URL.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new ProviderError('invalid_response', `OCR service returned an unsafe ${label} URL.`);
  return url.toString();
}

function normalizeTaskRef(ref: OcrTaskRef | undefined): MineruTaskRef | null {
  if (!ref || ref.provider !== 'mineru') return null;
  const modelVersion =
    typeof ref.modelVersion === 'string' && ref.modelVersion.trim().length <= 100
      ? ref.modelVersion.trim()
      : undefined;
  if (ref.mode === 'url')
    return typeof ref.taskId === 'string' && ref.taskId.length > 0
      ? ({ ...ref, ...(modelVersion ? { modelVersion } : {}) } as MineruTaskRef)
      : null;
  if (
    ref.mode !== 'upload' ||
    typeof ref.batchId !== 'string' ||
    typeof ref.uploadUrl !== 'string' ||
    typeof ref.fileName !== 'string' ||
    typeof ref.uploadComplete !== 'boolean'
  )
    return null;
  // Old checkpoints cannot distinguish a task created before PUT from a lost PUT response.
  return {
    ...ref,
    ...(modelVersion ? { modelVersion } : {}),
    uploadStarted: typeof ref.uploadStarted === 'boolean' ? ref.uploadStarted : true,
  } as MineruTaskRef;
}

function safeTaskRef(ref: MineruTaskRef): OcrTaskRef {
  if (ref.mode === 'url') return { ...ref };
  return {
    provider: ref.provider,
    mode: ref.mode,
    batchId: ref.batchId,
    fileName: ref.fileName,
    uploadStarted: ref.uploadStarted,
    uploadComplete: ref.uploadComplete,
    ...(ref.modelVersion ? { modelVersion: ref.modelVersion } : {}),
  };
}

function modelVersionFor(configured: string, parseMode: DocumentOcrInput['parseMode']): string {
  if (parseMode === 'ocr') return 'pipeline';
  if (parseMode === 'vlm') return 'vlm';
  return configured.trim();
}

export function createMineruOcrWorkflow(
  config: MineruOcrConfig,
  options: MineruOcrProviderOptions,
): DocumentOcrPort {
  const workflow = new MineruOcrTaskWorkflow(
    config,
    validateMineruOcrWorkflowConfig(config, options),
    options,
  );
  return { extract: (input, extractOptions) => workflow.extract(input, extractOptions) };
}

class MineruOcrTaskWorkflow {
  private readonly fetcher: Fetcher;
  private readonly baseUrl: URL;
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxPolls: number;
  private readonly maxUploadBytes: number;

  constructor(
    private readonly config: MineruOcrConfig,
    workflowConfig: MineruOcrWorkflowConfig,
    options: MineruOcrProviderOptions,
  ) {
    this.fetcher = options.fetcher ?? fetch;
    this.baseUrl = workflowConfig.baseUrl;
    this.pollIntervalMs = workflowConfig.pollIntervalMs;
    this.timeoutMs = workflowConfig.timeoutMs;
    this.maxPolls = workflowConfig.maxPolls;
    this.maxUploadBytes = workflowConfig.maxUploadBytes;
  }

  private async fetchResponse(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<Response> {
    try {
      return await this.fetcher(url, { ...init, redirect: 'error', signal });
    } catch (error) {
      throw requestError(error, signal, this.config.apiKey);
    }
  }

  private async apiJson(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
    const response = await this.fetchResponse(
      url,
      {
        ...init,
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          accept: 'application/json',
          ...(init.headers ?? {}),
        },
      },
      signal,
    );
    const payload = await readJson(response);
    const envelope = asRecord(payload, 'API response');
    if (!response.ok) {
      const message = messageFrom(payload, this.config.apiKey);
      throw new ProviderError(
        'http',
        `OCR service returned HTTP ${response.status}${message ? `: ${message}` : '.'}`,
        { status: response.status, requestId: traceIdFrom(payload) },
      );
    }
    if (envelope.code !== 0) {
      throw new ProviderError(
        'http',
        messageFrom(payload, this.config.apiKey) ?? 'OCR service rejected the request.',
        { requestId: traceIdFrom(payload) },
      );
    }
    return payload;
  }

  private async createUrlTask(
    url: string,
    language: string | undefined,
    modelVersion: string,
    signal: AbortSignal,
  ): Promise<MineruTaskRef> {
    const payload = await this.apiJson(
      endpoint(this.baseUrl, 'extract/task'),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          url,
          model_version: modelVersion,
          is_ocr: true,
          ...(language ? { language } : {}),
        }),
      },
      signal,
    );
    const data = asRecord((payload as ApiEnvelope).data, 'task submission');
    return {
      provider: 'mineru',
      mode: 'url',
      taskId: stringField(data, 'task_id', 'task id'),
      modelVersion,
    };
  }

  private async createUploadTask(
    filename: string,
    language: string | undefined,
    modelVersion: string,
    signal: AbortSignal,
  ): Promise<Extract<MineruTaskRef, { mode: 'upload' }>> {
    const payload = await this.apiJson(
      endpoint(this.baseUrl, 'file-urls/batch'),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: [{ name: filename, is_ocr: true }],
          model_version: modelVersion,
          ...(language ? { language } : {}),
        }),
      },
      signal,
    );
    const data = asRecord((payload as ApiEnvelope).data, 'upload request');
    const fileUrls = data.file_urls;
    if (!Array.isArray(fileUrls) || typeof fileUrls[0] !== 'string')
      throw new ProviderError('invalid_response', 'OCR service returned no signed upload URL.');
    if (fileUrls.length !== 1)
      throw new ProviderError(
        'invalid_response',
        'OCR service returned an unexpected upload URL count.',
      );
    return {
      provider: 'mineru',
      mode: 'upload',
      batchId: stringField(data, 'batch_id', 'batch id'),
      uploadUrl: assertHttpsUrl(fileUrls[0], 'signed upload'),
      fileName: filename,
      uploadStarted: false,
      uploadComplete: false,
      modelVersion,
    };
  }

  private async uploadFile(
    taskRef: Extract<MineruTaskRef, { mode: 'upload' }>,
    bytes: Uint8Array,
    signal: AbortSignal,
    onTaskCreated: DocumentOcrOptions['onTaskCreated'],
  ): Promise<Extract<MineruTaskRef, { mode: 'upload' }>> {
    if (taskRef.uploadComplete || taskRef.uploadStarted) return taskRef;
    const started: MineruTaskRef = { ...taskRef, uploadStarted: true };
    await onTaskCreated?.(started);
    const uploadUrl = assertHttpsUrl(taskRef.uploadUrl, 'signed upload');
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    const response = await this.fetchResponse(
      uploadUrl,
      { method: 'PUT', body: body.buffer as ArrayBuffer },
      signal,
    );
    await response.body?.cancel();
    if (!response.ok)
      throw new ProviderError('http', `OCR file upload returned HTTP ${response.status}.`, {
        status: response.status,
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      });
    const completed: MineruTaskRef = { ...started, uploadComplete: true };
    await onTaskCreated?.(completed);
    return completed as Extract<MineruTaskRef, { mode: 'upload' }>;
  }

  private async waitForDelay(ms: number, signal: AbortSignal): Promise<void> {
    if (ms === 0) {
      if (signal.aborted) throw requestError(signal.reason, signal, this.config.apiKey);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(done, ms);
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(requestError(signal.reason, signal, this.config.apiKey));
      };
      function done() {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  private async pollTask(taskRef: MineruTaskRef, signal: AbortSignal): Promise<CompletedTask> {
    for (let attempt = 0; attempt < this.maxPolls; attempt += 1) {
      if (attempt > 0) await this.waitForDelay(this.pollIntervalMs, signal);
      const url =
        taskRef.mode === 'url'
          ? endpoint(this.baseUrl, `extract/task/${encodeURIComponent(taskRef.taskId)}`)
          : endpoint(this.baseUrl, `extract-results/batch/${encodeURIComponent(taskRef.batchId)}`);
      const payload = await this.apiJson(url, { method: 'GET' }, signal);
      const data = asRecord((payload as ApiEnvelope).data, 'task status');
      const task = this.taskResult(taskRef, data);
      const state = stringField(task, 'state', 'task state');
      if (state === 'failed') {
        const errorMessage = safeProviderMessage(task.err_msg, this.config.apiKey);
        throw new ProviderError('http', errorMessage ?? 'OCR extraction failed.', {
          requestId: traceIdFrom(payload),
        });
      }
      if (
        state === 'waiting-file' &&
        taskRef.mode === 'upload' &&
        taskRef.uploadStarted &&
        !taskRef.uploadComplete
      ) {
        throw new ProviderError(
          'http',
          'MinerU still reports waiting-file after an upload with an unknown outcome. The saved task reference was retained and the file will not be uploaded again automatically; check the remote batch before starting another import.',
        );
      }
      if (state === 'done') return this.completedTask(task, taskRef);
      if (!['pending', 'waiting-file', 'running', 'converting'].includes(state))
        throw new ProviderError(
          'invalid_response',
          `OCR service returned unknown task state: ${state}.`,
        );
    }
    throw new ProviderError(
      'timeout',
      'OCR task exceeded the polling limit; its task reference is saved for retry.',
      { retryable: true },
    );
  }

  private taskResult(taskRef: MineruTaskRef, data: Record<string, unknown>) {
    if (taskRef.mode === 'url') return data;
    if (!Array.isArray(data.extract_result))
      throw new ProviderError('invalid_response', 'OCR service returned invalid batch results.');
    const result = data.extract_result
      .map((item) => asRecord(item, 'batch task result'))
      .find((item) => item.file_name === taskRef.fileName);
    if (!result)
      throw new ProviderError('invalid_response', 'OCR service omitted the uploaded file result.');
    return result;
  }

  private completedTask(task: Record<string, unknown>, taskRef: MineruTaskRef): CompletedTask {
    return {
      zipUrl: assertHttpsUrl(stringField(task, 'full_zip_url', 'result archive'), 'result archive'),
      dataId: typeof task.data_id === 'string' ? task.data_id : null,
      fileName:
        typeof task.file_name === 'string'
          ? task.file_name
          : typeof taskRef.fileName === 'string'
            ? taskRef.fileName
            : null,
    };
  }

  private async downloadZip(url: string, signal: AbortSignal): Promise<Uint8Array> {
    const response = await this.fetchResponse(
      assertHttpsUrl(url, 'result archive'),
      { method: 'GET', headers: { accept: 'application/zip,application/octet-stream' } },
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError('http', `OCR result download returned HTTP ${response.status}.`, {
        status: response.status,
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      });
    }
    return readBounded(response, 64 * 1024 * 1024);
  }

  private async createTask(
    input: DocumentOcrInput,
    extractOptions: DocumentOcrOptions,
    signal: AbortSignal,
  ): Promise<MineruTaskRef> {
    if (extractOptions.taskRefResume) {
      const resumed = normalizeTaskRef(extractOptions.taskRefResume);
      if (!resumed)
        throw new ProviderError(
          'configuration',
          'Saved OCR task reference belongs to another provider or is invalid.',
        );
      const taskRef = {
        ...resumed,
        modelVersion: resumed.modelVersion ?? modelVersionFor(this.config.model, input.parseMode),
      } as MineruTaskRef;
      if (
        (input.source.kind === 'url' && taskRef.mode !== 'url') ||
        (input.source.kind === 'file' && taskRef.mode !== 'upload')
      )
        throw new ProviderError(
          'configuration',
          'Saved OCR task reference does not match the source type.',
        );
      return taskRef;
    }
    const modelVersion = modelVersionFor(this.config.model, input.parseMode);
    const taskRef =
      input.source.kind === 'url'
        ? await this.createUrlTask(input.source.url, input.language, modelVersion, signal)
        : await this.createFileTask(
            input.source.filename,
            input.source.bytes,
            input.language,
            modelVersion,
            signal,
          );
    await extractOptions.onTaskCreated?.(taskRef);
    return taskRef;
  }

  private async createFileTask(
    filenameInput: string,
    bytes: Uint8Array,
    language: string | undefined,
    modelVersion: string,
    signal: AbortSignal,
  ): Promise<Extract<MineruTaskRef, { mode: 'upload' }>> {
    if (bytes.byteLength > this.maxUploadBytes)
      throw new ProviderError('invalid_response', 'OCR upload exceeds the configured size limit.');
    const filename = filenameInput.replace(/\\/gu, '/').split('/').at(-1) ?? '';
    if (!filename || /[\u0000-\u001f\u007f]/u.test(filename))
      throw new ProviderError('configuration', 'OCR upload filename is invalid.');
    return this.createUploadTask(filename, language, modelVersion, signal);
  }

  async extract(
    input: DocumentOcrInput,
    extractOptions: DocumentOcrOptions = {},
  ): Promise<DocumentOcrResult> {
    const operation = operationSignal(this.timeoutMs, extractOptions.signal);
    try {
      if (operation.signal.aborted)
        throw requestError(operation.signal.reason, operation.signal, this.config.apiKey);
      let taskRef = await this.createTask(input, extractOptions, operation.signal);
      if (input.source.kind === 'file' && taskRef.mode === 'upload' && !taskRef.uploadComplete)
        taskRef = await this.uploadFile(
          taskRef,
          input.source.bytes,
          operation.signal,
          extractOptions.onTaskCreated,
        );
      const completed = await this.pollTask(taskRef, operation.signal);
      const archive = await this.downloadZip(completed.zipUrl, operation.signal);
      const { markdown, entries: archiveEntries } = await markdownFromZip(archive);
      return {
        markdown,
        plaintext: markdownPlaintext(markdown),
        metadata: {
          engine: 'mineru',
          model: taskRef.modelVersion ?? modelVersionFor(this.config.model, input.parseMode),
          taskRef: safeTaskRef(taskRef),
          dataId: completed.dataId,
          fileName: completed.fileName,
          archiveEntries,
        },
      };
    } catch (error) {
      throw requestError(error, operation.signal, this.config.apiKey);
    }
  }
}
