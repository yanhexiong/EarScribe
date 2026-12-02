import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { createMineruOcrProvider } from './ocr.js';
import { ProviderError } from './types.js';

const apiBase = 'https://mineru.test/api/v4';
const apiKey = 'test-secret-token';
const config = { baseURL: apiBase, model: 'vlm', apiKey };

async function archive(markdown = '# Hello\n\nThis is **spoken text**.') {
  const zip = new JSZip();
  zip.file('result/full.md', markdown);
  return zip.generateAsync({ type: 'nodebuffer' });
}

function byteResponse(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Response(copy.buffer as ArrayBuffer);
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('MinerU OCR provider', () => {
  it('submits and polls a URL task, then downloads full.md without forwarding the token', async () => {
    const zip = await archive();
    const requests: Array<{ url: string; init: RequestInit }> = [];
    let polls = 0;
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      requests.push({ url: url.toString(), init });
      if (url.pathname === '/api/v4/extract/task' && init.method === 'POST') {
        return json({ code: 0, data: { task_id: 'task-1' }, msg: 'ok' });
      }
      if (url.pathname.endsWith('/extract/task/task-1')) {
        polls += 1;
        return json({
          code: 0,
          data:
            polls === 1
              ? { task_id: 'task-1', state: 'running' }
              : {
                  task_id: 'task-1',
                  state: 'done',
                  data_id: 'document-1',
                  full_zip_url: 'https://cdn.test/result.zip',
                },
          msg: 'ok',
        });
      }
      if (url.toString() === 'https://cdn.test/result.zip') return byteResponse(zip);
      throw new Error(`Unexpected request ${url}`);
    });
    const provider = createMineruOcrProvider(config, {
      fetcher: fetcher as typeof fetch,
      pollIntervalMs: 0,
    });
    const created: unknown[] = [];

    const result = await provider.extract(
      { source: { kind: 'url', url: 'https://public.example/document.pdf' }, language: 'en' },
      {
        onTaskCreated: (ref) => {
          created.push(ref);
        },
      },
    );

    expect(created).toEqual([
      { provider: 'mineru', mode: 'url', taskId: 'task-1', modelVersion: 'vlm' },
    ]);
    expect(result.markdown).toContain('# Hello');
    expect(result.plaintext).toContain('Hello');
    expect(result.plaintext).toContain('spoken text');
    expect(result.plaintext).not.toContain('#');
    expect(result.metadata).toMatchObject({
      engine: 'mineru',
      model: 'vlm',
      dataId: 'document-1',
      fileName: null,
      archiveEntries: ['result/full.md'],
    });
    expect(
      requests
        .filter(({ url }) => url.startsWith(apiBase))
        .every(({ init }) => new Headers(init.headers).get('authorization') === `Bearer ${apiKey}`),
    ).toBe(true);
    expect(
      new Headers(requests.find(({ url }) => url.startsWith('https://cdn.test'))?.init.headers).has(
        'authorization',
      ),
    ).toBe(false);
    const submitted = JSON.parse(String(requests[0]?.init.body)) as Record<string, unknown>;
    expect(submitted).toEqual({
      url: 'https://public.example/document.pdf',
      model_version: 'vlm',
      is_ocr: true,
      language: 'en',
    });
  });

  it.each([
    { parseMode: 'ocr' as const, modelVersion: 'pipeline' },
    { parseMode: 'vlm' as const, modelVersion: 'vlm' },
  ])(
    'submits $parseMode documents with MinerU model_version=$modelVersion',
    async ({ parseMode, modelVersion }) => {
      const zip = await archive('Mode-specific output.');
      const requests: Array<{ url: string; init: RequestInit }> = [];
      const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        requests.push({ url: url.toString(), init });
        if (url.pathname === '/api/v4/extract/task' && init.method === 'POST')
          return json({ code: 0, data: { task_id: 'mode-task' }, msg: 'ok' });
        if (url.pathname.endsWith('/extract/task/mode-task'))
          return json({
            code: 0,
            data: {
              state: 'done',
              data_id: 'mode-document',
              full_zip_url: 'https://cdn.test/mode-result.zip',
            },
          });
        if (url.toString() === 'https://cdn.test/mode-result.zip') return byteResponse(zip);
        throw new Error(`Unexpected request ${url}`);
      });
      const provider = createMineruOcrProvider(config, {
        fetcher: fetcher as typeof fetch,
        pollIntervalMs: 0,
      });
      const taskRefs: unknown[] = [];
      const result = await provider.extract(
        { source: { kind: 'url', url: 'https://public.example/document.pdf' }, parseMode },
        {
          onTaskCreated: (ref) => {
            taskRefs.push(ref);
          },
        },
      );

      const submitted = JSON.parse(String(requests[0]?.init.body)) as Record<string, unknown>;
      expect(submitted.model_version).toBe(modelVersion);
      expect(submitted.is_ocr).toBe(true);
      expect(result.metadata.model).toBe(modelVersion);
      expect(taskRefs).toEqual([
        { provider: 'mineru', mode: 'url', taskId: 'mode-task', modelVersion },
      ]);
    },
  );

  it('requests a signed upload, uploads bytes without Bearer auth, and polls batch results', async () => {
    const zip = await archive('A short dictation.');
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const savedRefs: unknown[] = [];
    const uploadBytes = new Uint8Array([1, 2, 3, 4]);
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      requests.push({ url: url.toString(), init });
      if (url.pathname === '/api/v4/file-urls/batch' && init.method === 'POST') {
        return json({
          code: 0,
          data: {
            batch_id: 'batch-1',
            file_urls: ['https://upload.test/signed?signature=temporary'],
          },
          msg: 'ok',
        });
      }
      if (url.origin === 'https://upload.test') return new Response(null, { status: 200 });
      if (url.pathname.endsWith('/extract-results/batch/batch-1'))
        return json({
          code: 0,
          data: {
            batch_id: 'batch-1',
            extract_result: [
              {
                file_name: 'lesson.pdf',
                state: 'done',
                data_id: 'local-doc-1',
                full_zip_url: 'https://cdn.test/upload-result.zip',
              },
            ],
          },
          msg: 'ok',
        });
      if (url.toString() === 'https://cdn.test/upload-result.zip') return byteResponse(zip);
      throw new Error(`Unexpected request ${url}`);
    });
    const provider = createMineruOcrProvider(config, {
      fetcher: fetcher as typeof fetch,
      pollIntervalMs: 0,
    });

    const result = await provider.extract(
      { source: { kind: 'file', filename: 'lesson.pdf', bytes: uploadBytes } },
      {
        onTaskCreated: (ref) => {
          savedRefs.push(ref);
        },
      },
    );

    expect(savedRefs).toEqual([
      {
        provider: 'mineru',
        mode: 'upload',
        batchId: 'batch-1',
        uploadUrl: 'https://upload.test/signed?signature=temporary',
        fileName: 'lesson.pdf',
        uploadStarted: false,
        uploadComplete: false,
        modelVersion: 'vlm',
      },
      {
        provider: 'mineru',
        mode: 'upload',
        batchId: 'batch-1',
        uploadUrl: 'https://upload.test/signed?signature=temporary',
        fileName: 'lesson.pdf',
        uploadStarted: true,
        uploadComplete: false,
        modelVersion: 'vlm',
      },
      {
        provider: 'mineru',
        mode: 'upload',
        batchId: 'batch-1',
        uploadUrl: 'https://upload.test/signed?signature=temporary',
        fileName: 'lesson.pdf',
        uploadStarted: true,
        uploadComplete: true,
        modelVersion: 'vlm',
      },
    ]);
    const uploadRequest = requests.find(({ url }) => url.startsWith('https://upload.test'))!;
    expect(new Headers(uploadRequest.init.headers).has('authorization')).toBe(false);
    expect([...new Uint8Array(uploadRequest.init.body as ArrayBuffer)]).toEqual([1, 2, 3, 4]);
    const batchBody = JSON.parse(String(requests[0]?.init.body)) as Record<string, unknown>;
    expect(batchBody).toEqual({
      files: [{ name: 'lesson.pdf', is_ocr: true }],
      model_version: 'vlm',
    });
    expect(result.metadata).toMatchObject({ engine: 'mineru', dataId: 'local-doc-1' });
    expect(JSON.stringify(result.metadata.taskRef)).not.toContain('signature');
  });

  it('resumes a completed upload task without requesting another batch or repeating PUT', async () => {
    const zip = await archive('Resumed output.');
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      requests.push({ url: url.toString(), init });
      if (url.pathname.endsWith('/extract-results/batch/batch-resume'))
        return json({
          code: 0,
          data: {
            extract_result: [
              {
                file_name: 'lesson.pdf',
                state: 'done',
                full_zip_url: 'https://cdn.test/resumed.zip',
              },
            ],
          },
        });
      if (url.toString() === 'https://cdn.test/resumed.zip') return byteResponse(zip);
      throw new Error(`Unexpected request ${url}`);
    });
    const provider = createMineruOcrProvider(config, { fetcher: fetcher as typeof fetch });

    const result = await provider.extract(
      { source: { kind: 'file', filename: 'lesson.pdf', bytes: new Uint8Array([9]) } },
      {
        taskRefResume: {
          provider: 'mineru',
          mode: 'upload',
          batchId: 'batch-resume',
          uploadUrl: 'https://upload.test/expired-or-unused',
          fileName: 'lesson.pdf',
          uploadComplete: true,
        },
      },
    );

    expect(result.markdown).toContain('Resumed output.');
    expect(requests).toHaveLength(2);
    expect(requests.every(({ url }) => !url.includes('/file-urls/batch'))).toBe(true);
  });

  it('polls an upload with unknown outcome without repeating its signed PUT', async () => {
    const zip = await archive('Recovered after upload response loss.');
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      requests.push({ url: url.toString(), init });
      if (url.pathname.endsWith('/extract-results/batch/batch-unknown'))
        return json({
          code: 0,
          data: {
            extract_result: [
              {
                file_name: 'lesson.pdf',
                state: 'done',
                full_zip_url: 'https://cdn.test/recovered.zip',
              },
            ],
          },
        });
      if (url.toString() === 'https://cdn.test/recovered.zip') return byteResponse(zip);
      throw new Error(`Unexpected request ${url}`);
    });
    const provider = createMineruOcrProvider(config, { fetcher: fetcher as typeof fetch });

    const result = await provider.extract(
      { source: { kind: 'file', filename: 'lesson.pdf', bytes: new Uint8Array([1, 2]) } },
      {
        taskRefResume: {
          provider: 'mineru',
          mode: 'upload',
          batchId: 'batch-unknown',
          uploadUrl: 'https://upload.test/same-signed-url',
          fileName: 'lesson.pdf',
          uploadStarted: true,
          uploadComplete: false,
        },
      },
    );

    expect(result.markdown).toContain('Recovered after upload response loss.');
    expect(requests).toHaveLength(2);
    expect(requests.every(({ url }) => !url.startsWith('https://upload.test'))).toBe(true);
  });

  it('stops on waiting-file after an uncertain upload and keeps the task ref available', async () => {
    const requests: string[] = [];
    const provider = createMineruOcrProvider(config, {
      fetcher: (async (input: string | URL) => {
        const url = new URL(input);
        requests.push(url.toString());
        return json({
          code: 0,
          data: {
            extract_result: [{ file_name: 'lesson.pdf', state: 'waiting-file' }],
          },
        });
      }) as typeof fetch,
    });

    await expect(
      provider.extract(
        { source: { kind: 'file', filename: 'lesson.pdf', bytes: new Uint8Array([1]) } },
        {
          taskRefResume: {
            provider: 'mineru',
            mode: 'upload',
            batchId: 'batch-still-waiting',
            uploadUrl: 'https://upload.test/same-signed-url',
            fileName: 'lesson.pdf',
            uploadStarted: true,
            uploadComplete: false,
          },
        },
      ),
    ).rejects.toThrow(/will not be uploaded again automatically/u);
    expect(requests).toEqual([
      'https://mineru.test/api/v4/extract-results/batch/batch-still-waiting',
    ]);
  });

  it('reports an unknown task state without attempting another upload', async () => {
    const requests: string[] = [];
    const provider = createMineruOcrProvider(config, {
      fetcher: (async (input: string | URL) => {
        const url = new URL(input);
        requests.push(url.toString());
        return json({
          code: 0,
          data: {
            extract_result: [{ file_name: 'lesson.pdf', state: 'queued-remotely' }],
          },
        });
      }) as typeof fetch,
    });

    await expect(
      provider.extract(
        { source: { kind: 'file', filename: 'lesson.pdf', bytes: new Uint8Array([1]) } },
        {
          taskRefResume: {
            provider: 'mineru',
            mode: 'upload',
            batchId: 'batch-unknown-state',
            uploadUrl: 'https://upload.test/same-signed-url',
            fileName: 'lesson.pdf',
            uploadStarted: true,
            uploadComplete: false,
          },
        },
      ),
    ).rejects.toThrow('OCR service returned unknown task state: queued-remotely.');
    expect(requests).toEqual([
      'https://mineru.test/api/v4/extract-results/batch/batch-unknown-state',
    ]);
  });

  it('redacts API keys from provider error text', async () => {
    const provider = createMineruOcrProvider(config, {
      fetcher: (async () => json({ code: 1001, msg: `Rejected key ${apiKey}` })) as typeof fetch,
    });

    await expect(
      provider.extract({ source: { kind: 'url', url: 'https://public.example/a.pdf' } }),
    ).rejects.toMatchObject({ message: 'Rejected key [redacted]' });
  });

  it('saves the submitted task ref on poll exhaustion and aborts cancelled operations', async () => {
    const created: unknown[] = [];
    const timeoutProvider = createMineruOcrProvider(config, {
      fetcher: (async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        if (url.pathname.endsWith('/extract/task') && init.method === 'POST')
          return json({ code: 0, data: { task_id: 'task-pending' } });
        return json({ code: 0, data: { task_id: 'task-pending', state: 'running' } });
      }) as typeof fetch,
      maxPolls: 1,
    });
    await expect(
      timeoutProvider.extract(
        { source: { kind: 'url', url: 'https://public.example/a.pdf' } },
        {
          onTaskCreated: (ref) => {
            created.push(ref);
          },
        },
      ),
    ).rejects.toMatchObject({ kind: 'timeout', retryable: true });
    expect(created).toEqual([
      { provider: 'mineru', mode: 'url', taskId: 'task-pending', modelVersion: 'vlm' },
    ]);

    const controller = new AbortController();
    let count = 0;
    const cancelProvider = createMineruOcrProvider(config, {
      fetcher: (async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        count += 1;
        if (url.pathname.endsWith('/extract/task') && init.method === 'POST')
          return json({ code: 0, data: { task_id: 'task-cancelled' } });
        controller.abort(new DOMException('Cancelled', 'AbortError'));
        throw init.signal?.reason;
      }) as typeof fetch,
    });
    await expect(
      cancelProvider.extract(
        { source: { kind: 'url', url: 'https://public.example/a.pdf' } },
        { signal: controller.signal },
      ),
    ).rejects.toThrow(/cancelled locally/u);
    expect(count).toBe(2);
  });

  it('rejects missing credentials and oversized archives', async () => {
    expect(() => createMineruOcrProvider({ ...config, apiKey: '' })).toThrow(ProviderError);
    const provider = createMineruOcrProvider(config, {
      fetcher: (async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        if (url.pathname.endsWith('/extract/task') && init.method === 'POST')
          return json({ code: 0, data: { task_id: 'task-large' } });
        if (url.pathname.endsWith('/extract/task/task-large'))
          return json({
            code: 0,
            data: { state: 'done', full_zip_url: 'https://cdn.test/large.zip' },
          });
        return new Response(new Blob(['x']).stream(), {
          headers: { 'content-length': String(65 * 1024 * 1024) },
        });
      }) as typeof fetch,
      pollIntervalMs: 0,
    });
    await expect(
      provider.extract({ source: { kind: 'url', url: 'https://public.example/a.pdf' } }),
    ).rejects.toThrow(/size limit/u);
  });

  it('rejects an oversized source file before creating a remote OCR task', async () => {
    const fetcher = vi.fn();
    const provider = createMineruOcrProvider(config, {
      fetcher: fetcher as typeof fetch,
      maxUploadBytes: 3,
    });

    await expect(
      provider.extract({
        source: { kind: 'file', filename: 'large.pdf', bytes: new Uint8Array([1, 2, 3, 4]) },
      }),
    ).rejects.toThrow(/size limit/u);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
