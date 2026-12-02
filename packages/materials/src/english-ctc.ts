import { ensureSpeechOnsetModel, applySpeechOnsetReview } from './speech-onset-review.js';
import { availableMemory } from 'node:process';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, open, rename, rm, lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  extensionsDirectory,
  legacyCacheDirectories,
  localRuntimeDirectory,
  venvPythonPath,
} from '@listening/platform';
import { runCtcProcess } from './english-ctc-process.js';
export { runCtcProcess } from './english-ctc-process.js';
import {
  CTC_EMISSIONS_MAX_BYTES,
  ctcAudioCachePath,
  ensureCtcEmissions,
  hasCtcEmissions,
  pruneCtcEmissions,
  removeEnglishCtcEmissionsForMedia,
  touchCtcAudioCache,
} from './english-ctc-emissions.js';
import {
  createEchogardenAligner,
  withoutSpeakerHeaders,
  type AcousticAlignerPort,
  type AcousticAlignmentInput,
  type AcousticAlignmentPreparationInput,
} from './forced-alignment.js';
import type { AudioTextAlignmentResult } from './types.js';

export const ENGLISH_CTC_ENGINE = `wav2vec2-base-960h-onnx-int8-v3-${(process.env.LISTENING_CTC_MODEL_SHA256 ?? 'c9567efbe9c1').slice(0, 12)}`;
export const ENGLISH_CTC_SHA256 =
  '9227cd180d8b20d1691797503ed65d9ea72887f9ed6f8bd45c045746b6d7bb00';
export const PUBLIC_CTC_FP32_URL =
  'https://huggingface.co/Xenova/wav2vec2-base-960h/resolve/a19f851b3d42865797e410752b4c570c871e4825/onnx/model.onnx';
export const PUBLIC_CTC_FP32_SHA256 =
  'e46614273f03ff4b87923a965e417fa72004825522cb007c9c25633b8475490d';
export const PUBLIC_CTC_REDUCED_SHA256 =
  'c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a';
export {
  CTC_EMISSIONS_MAX_BYTES,
  ctcAudioCachePath,
  pruneCtcEmissions,
  removeEnglishCtcEmissionsForMedia,
  touchCtcAudioCache,
};
const MODEL_NAME = 'english-ctc.int8.onnx';
const PUBLIC_CTC_FP32_SIZE = 377_887_594;
const CTC_DOWNLOAD_LIMIT = 512 * 1024 ** 2;
const activeDownloads = new Set<string>();
const abort = () => Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
function active(signal?: AbortSignal) {
  if (signal?.aborted) throw abort();
}

export async function verifyCtcFile(path: string, expected: string, signal?: AbortSignal) {
  const hash = createHash('sha256');
  const file = await open(path, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    while (true) {
      active(signal);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
  if (hash.digest('hex') !== expected.toLowerCase())
    throw new Error('英文 CTC 模型 SHA256 校验失败');
}

export interface CtcModelOptions {
  cachedOnly?: boolean;
  currentOnly?: boolean;
  cacheDir?: string;
  modelUrl?: string;
  /** Defaults to public fp32 preparation when no explicit model override is supplied. */
  prepareFromPublicFp32?: boolean;
  sourceSha256?: string;
  /** Injectable for deterministic low-memory fallback tests. */
  availableMemoryBytes?: () => number;
  quantizePython?: string;
  quantizeScript?: string;
  quantizeEnvironment?: NodeJS.ProcessEnv;
  quantizeSourcePath?: string;
  fetch?: typeof fetch;
  modelSha256?: string;
}
/** Retain a verified legacy artifact; an explicit override always takes precedence. */
export function resolveEnglishCtcModel(options: CtcModelOptions = {}): CtcModelOptions {
  const explicit = options.modelUrl ?? process.env.LISTENING_CTC_MODEL_URL;
  const digest = options.modelSha256 ?? process.env.LISTENING_CTC_MODEL_SHA256;
  if (explicit || digest || options.prepareFromPublicFp32 !== undefined)
    return { ...options, prepareFromPublicFp32: options.prepareFromPublicFp32 ?? false };
  const currentReduced = join(
    extensionsDirectory(),
    'models',
    'english-ctc',
    PUBLIC_CTC_REDUCED_SHA256,
    MODEL_NAME,
  );
  const legacy =
    !options.currentOnly && !options.cacheDir && !existsSync(currentReduced)
      ? legacyCacheDirectories()
          .map((dir) => join(dir, 'english-ctc-v1'))
          .find((dir) => existsSync(join(dir, MODEL_NAME)))
      : undefined;
  if (legacy)
    return {
      ...options,
      cacheDir: legacy,
      modelSha256: ENGLISH_CTC_SHA256,
      prepareFromPublicFp32: false,
    };
  return { ...options, prepareFromPublicFp32: true, modelSha256: PUBLIC_CTC_REDUCED_SHA256 };
}
function ctcModelDigest(options: CtcModelOptions) {
  return (
    options.modelSha256 ??
    process.env.LISTENING_CTC_MODEL_SHA256 ??
    (options.prepareFromPublicFp32 ? PUBLIC_CTC_REDUCED_SHA256 : ENGLISH_CTC_SHA256)
  );
}

function ctcModelPath(options: CtcModelOptions) {
  const digest = ctcModelDigest(options);
  if (options.cacheDir) return join(options.cacheDir, MODEL_NAME);
  // Check the digest before using it as a path segment.
  const directory = /^[a-f0-9]{64}$/i.test(digest) ? digest : 'invalid';
  const current = join(extensionsDirectory(), 'models', 'english-ctc', directory, MODEL_NAME);
  if (options.currentOnly || existsSync(current)) return current;
  const legacyName = digest === ENGLISH_CTC_SHA256 ? 'english-ctc-v1' : `english-ctc-${directory}`;
  return (
    legacyCacheDirectories()
      .map((root) => join(root, legacyName, MODEL_NAME))
      .find(existsSync) ?? current
  );
}

export function englishCtcModelPath(options: CtcModelOptions = {}) {
  return ctcModelPath(resolveEnglishCtcModel(options));
}
export const acceleratorCtcModel = {
  modelUrl: PUBLIC_CTC_FP32_URL,
  modelSha256: PUBLIC_CTC_FP32_SHA256,
  prepareFromPublicFp32: false,
  currentOnly: true,
} satisfies CtcModelOptions;
// Measured peak (~797 MiB with the reload skip in quantize-english-ctc.py) plus headroom for the
// allocator and parent worker. Check before download and again before quantization:
// availableMemory honours the process's cgroup limit on Node 24.
export const CTC_QUANTIZATION_REQUIRED_BYTES = 1000 * 1024 * 1024;
function checkQuantizationMemory(options: CtcModelOptions) {
  const free = (options.availableMemoryBytes ?? availableMemory)();
  if (free < CTC_QUANTIZATION_REQUIRED_BYTES)
    throw new Error(
      `本地量化可用内存不足（${Math.floor(free / 1048576)} MiB，需要至少 ${CTC_QUANTIZATION_REQUIRED_BYTES / 1048576} MiB）；请释放内存后重试，或配置已量化模型 URL 和 SHA256`,
    );
}
function ctcDownloadUrls(url: URL, digest: string): URL[] {
  const upstream = new URL(PUBLIC_CTC_FP32_URL);
  if (digest !== PUBLIC_CTC_FP32_SHA256 || !url.pathname.endsWith(upstream.pathname)) return [url];
  const mirror = new URL(upstream.pathname, 'https://hf-mirror.com');
  return [...new Map([url, upstream, mirror].map((source) => [source.href, source])).values()];
}

async function partialBytes(path: string): Promise<number> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new Error('英文 CTC 下载分片必须是普通文件。');
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return 0;
  }
}

async function streamCtcPart(
  path: string,
  url: URL,
  expectedSize: number | undefined,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<void> {
  let offset = await partialBytes(path);
  if (offset > (expectedSize ?? CTC_DOWNLOAD_LIMIT)) {
    await rm(path, { force: true });
    offset = 0;
  }
  if (expectedSize && offset === expectedSize) return;
  const idle = new AbortController();
  const combined = AbortSignal.any(signal ? [idle.signal, signal] : [idle.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => idle.abort(new Error('英文 CTC 下载连接超时，已保留下载进度')),
      25_000,
    );
    timer.unref();
  };
  touch();
  try {
    const response = await fetcher(url.href, {
      signal: combined,
      headers: offset
        ? { Range: `bytes=${offset}-`, 'Accept-Encoding': 'identity' }
        : { 'Accept-Encoding': 'identity' },
    });
    if (
      response.status === 416 &&
      offset > 0 &&
      expectedSize === undefined &&
      response.headers.get('content-range') === `bytes */${offset}`
    ) {
      await response.body?.cancel();
      return;
    }
    if (![200, 206].includes(response.status) || !response.body) {
      await response.body?.cancel();
      throw new Error(`英文模型下载失败（HTTP ${response.status}）`);
    }
    let total = expectedSize;
    let responseEnd: number | undefined;
    if (response.status === 206) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
      if (
        !range ||
        Number(range[1]) !== offset ||
        Number(range[2]) < offset ||
        Number(range[2]) >= Number(range[3]) ||
        Number(range[3]) > CTC_DOWNLOAD_LIMIT ||
        (expectedSize !== undefined && Number(range[3]) !== expectedSize)
      ) {
        await response.body.cancel();
        throw new Error('英文 CTC 下载源返回了无效的断点响应。');
      }
      responseEnd = Number(range[2]) + 1;
      total = Number(range[3]);
    } else {
      offset = 0;
      const length = Number(response.headers.get('content-length'));
      if (
        length > CTC_DOWNLOAD_LIMIT ||
        (length > 0 && expectedSize !== undefined && length !== expectedSize)
      ) {
        await response.body.cancel();
        throw new Error('英文 CTC 模型下载大小与固定清单不符。');
      }
      if (length > 0) total ??= length;
    }
    const reader = response.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    combined.addEventListener('abort', cancel, { once: true });
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      combined.throwIfAborted();
      file = await open(path, offset ? 'a' : 'w', 0o600);
      let reported = offset;
      if (offset) progress('继续下载英文 CTC 模型', offset, total);
      for (;;) {
        const next = await reader.read();
        combined.throwIfAborted();
        if (next.done) break;
        touch();
        if (offset + next.value.length > (responseEnd ?? total ?? CTC_DOWNLOAD_LIMIT))
          throw new Error('英文 CTC 模型超出下载大小上限。');
        await file.writeFile(next.value);
        offset += next.value.length;
        if (offset - reported >= 4 * 1024 ** 2 || offset === total) {
          reported = offset;
          progress('下载英文 CTC 模型', offset, total);
        }
      }
      if (total !== undefined && offset !== total)
        throw new Error('英文 CTC 下载提前中断，已保留下载进度。');
    } finally {
      combined.removeEventListener('abort', cancel);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      await file?.close();
    }
  } finally {
    clearTimeout(timer);
  }
}

const CTC_RANGE_BYTES = 8 * 1024 ** 2;
const CTC_RANGE_CONNECTIONS = 8;

async function fetchCtcRange(
  source: URL,
  start: number,
  end: number,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Buffer> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  const response = await fetcher(source.href, {
    signal: requestSignal,
    headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
  });
  if (
    response.status !== 206 ||
    !response.body ||
    response.headers.get('content-range') !== `bytes ${start}-${end}/${PUBLIC_CTC_FP32_SIZE}`
  ) {
    await response.body?.cancel();
    throw new Error('英文 CTC 下载源不支持并行断点请求。');
  }
  const bytes = Buffer.allocUnsafe(end - start + 1);
  let count = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      requestSignal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      if (count + next.value.length > bytes.length)
        throw new Error('英文 CTC 并行分片大小超过清单。');
      bytes.set(next.value, count);
      count += next.value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (count !== bytes.length) throw new Error('英文 CTC 并行分片提前中断。');
  return bytes;
}

async function fetchPinnedCtcRanges(
  path: string,
  source: URL,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<void> {
  let offset = await partialBytes(path);
  if (offset > PUBLIC_CTC_FP32_SIZE) {
    await rm(path, { force: true });
    offset = 0;
  }
  if (offset === PUBLIC_CTC_FP32_SIZE) return;
  if (offset) progress('继续下载英文 CTC 模型', offset, PUBLIC_CTC_FP32_SIZE);
  const file = await open(path, 'a', 0o600);
  try {
    while (offset < PUBLIC_CTC_FP32_SIZE) {
      active(signal);
      const controller = new AbortController();
      const batchSignal = AbortSignal.any(
        signal ? [signal, controller.signal] : [controller.signal],
      );
      const requests: Promise<Buffer>[] = [];
      for (
        let start = offset;
        start < PUBLIC_CTC_FP32_SIZE && requests.length < CTC_RANGE_CONNECTIONS;
        start += CTC_RANGE_BYTES
      ) {
        const end = Math.min(start + CTC_RANGE_BYTES, PUBLIC_CTC_FP32_SIZE) - 1;
        requests.push(
          fetchCtcRange(source, start, end, fetcher, batchSignal).catch((error) => {
            controller.abort(error);
            throw error;
          }),
        );
      }
      // Append only complete contiguous batches, so the next run can safely resume from stat.size.
      const results = await Promise.allSettled(requests);
      for (const result of results) {
        active(signal);
        if (result.status === 'rejected') throw result.reason;
      }
      for (const result of results) {
        if (result.status !== 'fulfilled') break;
        await file.writeFile(result.value);
        offset += result.value.length;
        progress('下载英文 CTC 模型', offset, PUBLIC_CTC_FP32_SIZE);
      }
    }
  } finally {
    await file.close();
  }
}
async function downloadCtcPart(
  dir: string,
  url: URL,
  digest: string,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<string> {
  const part = join(dir, `.ctc-${digest}.part`);
  const expectedSize = digest === PUBLIC_CTC_FP32_SHA256 ? PUBLIC_CTC_FP32_SIZE : undefined;
  const sources = ctcDownloadUrls(url, digest);
  const errors: unknown[] = [];
  for (const source of sources) {
    active(signal);
    progress(`下载源：${source.origin}${source.pathname}`);
    try {
      if (
        expectedSize !== undefined &&
        source.pathname.endsWith(new URL(PUBLIC_CTC_FP32_URL).pathname)
      ) {
        try {
          await fetchPinnedCtcRanges(part, source, fetcher, signal, progress);
        } catch (error) {
          active(signal);
          progress('并行下载未完成，使用单连接续传');
          await streamCtcPart(part, source, expectedSize, fetcher, signal, progress);
        }
      } else {
        await streamCtcPart(part, source, expectedSize, fetcher, signal, progress);
      }
      try {
        await verifyCtcFile(part, digest, signal);
      } catch (error) {
        active(signal);
        await rm(part, { force: true });
        throw error;
      }
      return part;
    } catch (error) {
      active(signal);
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(
    errors,
    `所有英文 CTC 下载源均失败：${errors.map((error) => (error as Error).message).join('；')}`,
  );
}
/** Verify and atomically install ONNX; first use quantizes the pinned public export. */
export async function ensureEnglishCtcModel(
  options: CtcModelOptions = {},
  signal?: AbortSignal,
  progress: (label: string, completed?: number, total?: number) => void = () => {},
) {
  active(signal);
  options = resolveEnglishCtcModel(options);
  const expected = ctcModelDigest(options).toLowerCase();
  if (!/^[a-f0-9]{64}$/i.test(expected)) throw new Error('英文 CTC 模型需要有效的 SHA256');
  const model = ctcModelPath(options);
  const dir = dirname(model);
  let exists = true;
  try {
    await access(model);
  } catch {
    exists = false;
  }
  if (exists) {
    progress('校验英文 CTC 模型');
    await verifyCtcFile(model, expected, signal);
    return model;
  }
  if (options.cachedOnly)
    throw new Error('请先在「设置与备份 → 扩展组件与本地依赖」下载英文 CTC 对齐模型。');
  const configuredUrl =
    options.modelUrl ??
    process.env.LISTENING_CTC_MODEL_URL ??
    (options.prepareFromPublicFp32 ? PUBLIC_CTC_FP32_URL : undefined);
  if (!configuredUrl)
    throw new Error(
      '缺少预构建英文 CTC 模型：请配置 LISTENING_CTC_MODEL_URL 和 LISTENING_CTC_MODEL_SHA256；客户端不自动安装 PyTorch。',
    );
  if (
    !options.prepareFromPublicFp32 &&
    !(options.modelSha256 ?? process.env.LISTENING_CTC_MODEL_SHA256)
  )
    throw new Error('自定义英文 CTC 下载必须同时配置 LISTENING_CTC_MODEL_SHA256');
  const url = new URL(configuredUrl);
  if (url.hostname === 'huggingface.co' && process.env.HF_ENDPOINT) {
    const endpoint = new URL(process.env.HF_ENDPOINT);
    url.protocol = endpoint.protocol;
    url.host = endpoint.host;
    url.pathname = endpoint.pathname.replace(/\/$/, '') + url.pathname;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('英文 CTC 模型下载地址必须是无凭据的 HTTP(S) URL');
  if (options.prepareFromPublicFp32) checkQuantizationMemory(options);
  await mkdir(dir, { recursive: true });
  const digest = (
    options.prepareFromPublicFp32 ? (options.sourceSha256 ?? PUBLIC_CTC_FP32_SHA256) : expected
  ).toLowerCase();
  if (!/^[a-f0-9]{64}$/iu.test(digest)) throw new Error('英文 CTC 源模型需要有效的 SHA256');
  if (activeDownloads.has(model)) throw new Error('英文 CTC 模型已在下载，请等待当前任务完成。');
  activeDownloads.add(model);
  let work: string | undefined;
  try {
    let downloaded: string;
    if (options.prepareFromPublicFp32 && options.quantizeSourcePath) {
      downloaded = options.quantizeSourcePath;
      await verifyCtcFile(downloaded, digest, signal);
    } else {
      downloaded = await downloadCtcPart(
        dir,
        url,
        digest,
        options.fetch ?? fetch,
        signal,
        progress,
      );
    }
    if (!options.prepareFromPublicFp32) {
      active(signal);
      await rename(downloaded, model);
      progress('英文 CTC 模型已就绪');
      return model;
    }
    work = await mkdtemp(join(dir, '.download-'));
    const python =
      options.quantizePython ??
      process.env.LISTENING_CTC_PYTHON ??
      venvPythonPath(localRuntimeDirectory());
    checkQuantizationMemory(options);
    progress('本地量化英文 ONNX 模型（无需 PyTorch）');
    await runCtcProcess(
      python,
      [
        options.quantizeScript ?? resolve('scripts/quantize-english-ctc.py'),
        '--source',
        downloaded,
        '--output',
        join(work, MODEL_NAME),
      ],
      null,
      { signal, progress, env: options.quantizeEnvironment },
    );
    await verifyCtcFile(join(work, MODEL_NAME), expected, signal);
    active(signal);
    await rename(join(work, MODEL_NAME), model);
    if (downloaded !== options.quantizeSourcePath) await rm(downloaded, { force: true });
    progress('英文 CTC 模型已就绪');
    return model;
  } finally {
    activeDownloads.delete(model);
    if (work) await rm(work, { recursive: true, force: true });
  }
}

export interface EnglishCtcOptions extends CtcModelOptions {
  dataDir: string;
  python?: string;
  scriptPath?: string;
  crossCheck?: boolean;
  /** Optional independent onset check; marks review without altering any boundary. */
  vadReview?: boolean;
  /** Explicit audit override; undefined follows the model preprocessing contract. */
  normalizeInput?: boolean;
  fallback?: AcousticAlignerPort;
  resolveInference?: (legacyPython: string) => Promise<CtcRouting>;
}
interface CtcRouting {
  routes: { device: string; python: string; env: NodeJS.ProcessEnv }[];
  unavailable: string[];
  strict: boolean;
}

function ctcModelForRoutes(options: EnglishCtcOptions, routing?: CtcRouting) {
  const wantAccelerator = routing?.routes.some((route) => route.device !== 'cpu');
  if (wantAccelerator && routing) {
    if (existsSync(englishCtcModelPath(acceleratorCtcModel))) return acceleratorCtcModel;
    routing.unavailable.push('FP32 CTC model is unavailable');
    routing.routes = routing.routes.filter((route) => route.device === 'cpu');
  }
  return resolveEnglishCtcModel(options);
}

const ctcExecutionKey = (route?: CtcRouting) =>
  route && (route.strict || route.unavailable.length || route.routes[0]?.device !== 'cpu')
    ? JSON.stringify([route.routes.map((entry) => entry.device), route.unavailable, route.strict])
    : undefined;

function ctcRunner(routing?: CtcRouting): typeof runCtcProcess {
  if (!routing) return runCtcProcess;
  return async (_python, args, request, options) => {
    const failures = [...routing.unavailable];
    let lastError: unknown;
    for (const route of routing.routes) {
      try {
        return await runCtcProcess(route.python, args, request, {
          ...options,
          env: { ...route.env, LISTENING_INFERENCE_FALLBACK: failures.join('; ') || undefined },
        });
      } catch (error) {
        options?.signal?.throwIfAborted();
        lastError = error;
        if (routing.strict) throw error;
        failures.push(route.device + ' CTC failed');
      }
    }
    throw lastError ?? new Error(failures.join('; ') || 'No local CTC runtime is available.');
  };
}
interface CtcWord {
  text: string;
  startOffset: number;
  endOffset: number;
  startMs: number;
  endMs: number;
  confidence: number;
}
export function ctcNeedsListeningReview(
  posterior: number,
  disagreementMs: number | null,
  modelSha256 = ENGLISH_CTC_SHA256,
) {
  return (
    posterior < (modelSha256 === PUBLIC_CTC_REDUCED_SHA256 ? 0.0005 : 0.00032) ||
    (disagreementMs !== null && disagreementMs > 500)
  );
}
export function createEnglishCtcAligner(options: EnglishCtcOptions): AcousticAlignerPort {
  const fallback = options.fallback ?? createEchogardenAligner({ dataDir: options.dataDir });
  const runtime = new EnglishCtcRuntime(options);
  return {
    prepareEmissions: (input) => prepareEnglishEmissions(input, options, runtime),
    hasPreparedEmissions: (input) => hasPreparedEnglishEmissions(input, options),
    align: (input) => alignEnglishCtc(input, options, runtime, fallback),
  };
}

interface PreparedCtcRuntime {
  python: string;
  selected: CtcModelOptions;
  modelPath: string;
  modelSha256: string;
  normalizeInput?: boolean;
}

class EnglishCtcRuntime {
  private readonly prepared = new Map<string, Promise<PreparedCtcRuntime>>();

  constructor(private readonly options: EnglishCtcOptions) {}

  resolve(
    signal: AbortSignal | undefined,
    progress: (label: string, completed?: number, total?: number) => void,
    selected = resolveEnglishCtcModel(this.options),
    routing?: CtcRouting,
  ): Promise<PreparedCtcRuntime> {
    const key = ctcModelDigest(selected);
    const saved = this.prepared.get(key);
    if (saved) return saved;
    const pending = this.prepare(signal, progress, selected, routing);
    this.prepared.set(key, pending);
    return pending.catch((error) => {
      if (this.prepared.get(key) === pending) this.prepared.delete(key);
      throw error;
    });
  }

  private async prepare(
    signal: AbortSignal | undefined,
    progress: (label: string, completed?: number, total?: number) => void,
    selected: CtcModelOptions,
    routed?: CtcRouting,
  ): Promise<PreparedCtcRuntime> {
    const legacyPython = resolveCtcPython(this.options);
    const python =
      routed?.routes.find((route) => route.device === 'cpu')?.python ??
      routed?.routes[0]?.python ??
      legacyPython;
    await runCtcProcess(python, ['-c', 'import numpy, onnxruntime, soundfile, num2words'], null, {
      signal,
      timeoutMs: 30000,
    });
    const modelPath = await ensureEnglishCtcModel(
      {
        ...selected,
        cachedOnly: this.options.cachedOnly,
        quantizePython: this.options.quantizePython ?? python,
      },
      signal,
      progress,
    );
    const modelSha256 = ctcModelDigest(selected);
    return {
      python,
      selected,
      modelPath,
      modelSha256,
      normalizeInput:
        this.options.normalizeInput ??
        (modelSha256 === PUBLIC_CTC_REDUCED_SHA256 ? false : undefined),
    };
  }
}

function resolveCtcPython(options: EnglishCtcOptions): string {
  return (
    options.python ??
    process.env.LISTENING_CTC_PYTHON ??
    (process.env.LISTENING_LOCAL_INFERENCE_ENV
      ? venvPythonPath(process.env.LISTENING_LOCAL_INFERENCE_ENV)
      : ([
          venvPythonPath(localRuntimeDirectory()),
          ...legacyCacheDirectories().map((dir) => venvPythonPath(join(dir, 'english-ctc'))),
        ].find(existsSync) ?? venvPythonPath(localRuntimeDirectory())))
  );
}

function preparationProgress(input: AcousticAlignmentPreparationInput) {
  return (label: string, completed?: number, total?: number) =>
    input.onProgress?.({
      label,
      status: 'running',
      completed,
      total,
      ...(completed !== undefined
        ? {
            unit: label.includes('下载') ? 'bytes' : label.includes('窗口') ? 'count' : 'seconds',
            ...(label.includes('窗口') ? { unitLabel: '窗口' } : {}),
          }
        : {}),
    });
}

async function prepareEnglishEmissions(
  input: AcousticAlignmentPreparationInput,
  options: EnglishCtcOptions,
  runtime: EnglishCtcRuntime,
): Promise<void> {
  active(input.signal);
  const progress = preparationProgress(input);
  const routing = await options.resolveInference?.(resolveCtcPython(options));
  const selected = ctcModelForRoutes(options, routing);
  const prepared = await runtime.resolve(input.signal, progress, selected, routing);
  await ensureCtcEmissions(
    {
      ...input,
      onProgress: preparationProgress(input),
    },
    {
      dataDir: options.dataDir,
      modelPath: prepared.modelPath,
      modelSha256: prepared.modelSha256,
      python: prepared.python,
      scriptPath: options.scriptPath ?? resolve('scripts/english-ctc-runtime.py'),
      normalizeInput: prepared.normalizeInput,
      executionKey: ctcExecutionKey(routing),
    },
    ctcRunner(routing),
  );
}

async function hasPreparedEnglishEmissions(
  input: AcousticAlignmentPreparationInput,
  options: EnglishCtcOptions,
): Promise<boolean> {
  active(input.signal);
  const routing = await options.resolveInference?.(resolveCtcPython(options));
  const selected = ctcModelForRoutes(options, routing);
  const modelSha256 = ctcModelDigest(selected);
  return hasCtcEmissions(
    { audioPath: input.audioPath, mediaId: input.mediaId, signal: input.signal },
    {
      dataDir: options.dataDir,
      modelSha256,
      normalizeInput:
        options.normalizeInput ?? (modelSha256 === PUBLIC_CTC_REDUCED_SHA256 ? false : undefined),
      executionKey: ctcExecutionKey(routing),
    },
  );
}

function alignmentProgress(input: AcousticAlignmentInput) {
  return (label: string, completed?: number, total?: number) =>
    input.onProgress?.({
      label,
      status: 'running',
      completed,
      total,
      ...(completed === undefined
        ? {}
        : {
            unit: label.includes('下载') ? 'bytes' : label.includes('窗口') ? 'count' : 'seconds',
            ...(label.includes('窗口') ? { unitLabel: '窗口' } : {}),
          }),
    });
}

async function runCtcAlignment(
  input: AcousticAlignmentInput,
  options: EnglishCtcOptions,
  runtime: EnglishCtcRuntime,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<AudioTextAlignmentResult> {
  const routing = await options.resolveInference?.(resolveCtcPython(options));
  const selected = ctcModelForRoutes(options, routing);
  const prepared = await runtime.resolve(input.signal, progress, selected, routing);
  const emissionsPath = await ensureCtcEmissions(
    {
      audioPath: input.emissionsAudioPath ?? input.audioPath,
      mediaId: input.audio.mediaId,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
      cpuThreads: input.cpuThreads,
      windowWorkers: input.windowWorkers,
      onProgress: (label, completed, total) => progress(label, completed, total),
    },
    {
      dataDir: options.dataDir,
      modelPath: prepared.modelPath,
      modelSha256: prepared.modelSha256,
      python: prepared.python,
      scriptPath: options.scriptPath ?? resolve('scripts/english-ctc-runtime.py'),
      normalizeInput: prepared.normalizeInput,
      executionKey: ctcExecutionKey(routing),
    },
    ctcRunner(routing),
  );
  const transformed = withoutSpeakerHeaders(input.document);
  const words = [...transformed.text.matchAll(/[a-z0-9]+(?:['’][a-z0-9]+)*/giu)].map((match) => ({
    text: match[0],
    startOffset: transformed.sourceOffsets[match.index!]!,
    endOffset: transformed.sourceOffsets[match.index! + match[0].length - 1]! + 1,
  }));
  const vad = await optionalSpeechOnsetModel(options, input.signal, prepared.modelPath, progress);
  if (options.vadReview) progress('核验语音起音与句首');
  const raw = await runCtcProcess(
    routing?.routes.find((route) => route.device === 'cpu')?.python ??
      routing?.routes[0]?.python ??
      prepared.python,
    [options.scriptPath ?? resolve('scripts/english-ctc-runtime.py')],
    {
      audioPath: input.emissionsAudioPath ?? input.audioPath,
      emissionsPath,
      numbaCacheDir: join(options.dataDir, 'ctc-numba'),
      words,
      ...(input.emissionRangeMs ? { emissionRangeMs: input.emissionRangeMs } : {}),
      ...(vad.modelPath ? { vadAudioPath: input.audioPath, vadModelPath: vad.modelPath } : {}),
    },
    { signal: input.signal, progress, timeoutMs: input.timeoutMs },
  );
  if (!raw || !Array.isArray(raw.words) || raw.words.length !== words.length)
    throw new Error('英文 CTC 返回词数不一致');
  const result = ctcResult(
    input,
    raw.words,
    words,
    (prepared.modelSha256 === PUBLIC_CTC_FP32_SHA256
      ? 'wav2vec2-base-960h-onnx-fp32-'
      : 'wav2vec2-base-960h-onnx-int8-v2-') + prepared.modelSha256.slice(0, 12),
    prepared.modelSha256,
  );
  result.modelSha256 = prepared.modelSha256;
  if (
    typeof raw.actualProfile === 'string' &&
    typeof raw.actualDevice === 'string' &&
    typeof raw.executionProvider === 'string'
  ) {
    result.inference = {
      actualProfile: raw.actualProfile,
      actualDevice: raw.actualDevice,
      executionProvider: raw.executionProvider,
      fallbackReason: typeof raw.fallbackReason === 'string' ? raw.fallbackReason : null,
    };
  }
  if (options.vadReview)
    applySpeechOnsetReview(
      result,
      raw.vadRegions,
      input.audio.originalOffsetMs ?? 0,
      vad.error ?? (typeof raw.vadError === 'string' ? raw.vadError : 'VAD 返回格式无效'),
    );
  return result;
}

async function optionalSpeechOnsetModel(
  options: EnglishCtcOptions,
  signal: AbortSignal | undefined,
  modelPath: string,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<{ modelPath?: string; error?: string }> {
  if (!options.vadReview || options.cachedOnly) return {};
  try {
    return {
      modelPath: await ensureSpeechOnsetModel(
        dirname(modelPath),
        { fetch: options.fetch },
        signal,
        progress,
      ),
    };
  } catch (error) {
    active(signal);
    return { error: error instanceof Error ? error.message : '未知错误' };
  }
}

async function alignEnglishCtc(
  input: AcousticAlignmentInput,
  options: EnglishCtcOptions,
  runtime: EnglishCtcRuntime,
  fallback: AcousticAlignerPort,
): Promise<AudioTextAlignmentResult> {
  active(input.signal);
  const progress = alignmentProgress(input);
  let result: AudioTextAlignmentResult;
  try {
    result = await runCtcAlignment(input, options, runtime, progress);
  } catch (error) {
    active(input.signal);
    if (
      process.env.LISTENING_INFERENCE_STRICT === '1' ||
      (error instanceof Error && error.name === 'AbortError')
    )
      throw error;
    progress('英文 CTC 不可用，回退到 DTW');
    const aligned = await fallback.align(input);
    aligned.warnings.push({
      code: 'english_ctc_fallback',
      sourceAnchor: null,
      message: `英文 CTC 不可用，已回退到 DTW：${error instanceof Error ? error.message : '未知错误'}`,
    });
    return aligned;
  }
  if (options.crossCheck === true) await crossCheckCtcResult(input, result, fallback, progress);
  input.onProgress?.({ label: '英文 CTC 对齐完成，请确认文稿', status: 'completed' });
  return result;
}

async function crossCheckCtcResult(
  input: AcousticAlignmentInput,
  result: AudioTextAlignmentResult,
  fallback: AcousticAlignerPort,
  progress: (label: string, completed?: number, total?: number) => void,
): Promise<void> {
  progress('交叉检查 DTW 边界（不覆盖 CTC 时间）');
  try {
    const comparison = await fallback.align(input);
    for (const segment of result.segments) {
      const other = comparison.segments.find(
        (candidate) =>
          candidate.sourceStartOffset === segment.sourceStartOffset &&
          candidate.sourceEndOffset === segment.sourceEndOffset,
      );
      const delta =
        other?.timeStartMs != null && other.timeEndMs != null
          ? Math.max(
              Math.abs(segment.timeStartMs! - other.timeStartMs),
              Math.abs(segment.timeEndMs! - other.timeEndMs),
            )
          : null;
      segment.evidence.push(
        delta == null ? 'dtw_cross_check_unavailable' : `dtw_disagreement_ms:${delta}`,
      );
      if (
        delta == null ||
        ctcNeedsListeningReview(segment.confidence ?? 0, delta, result.modelSha256)
      )
        segment.evidence.push('listening_review_recommended');
    }
  } catch {
    active(input.signal);
    result.warnings.push({
      code: 'ctc_cross_check_failed',
      sourceAnchor: null,
      message: 'DTW 交叉检查失败，保留 CTC 时间并建议试听。',
    });
    result.segments.forEach((segment) => segment.evidence.push('listening_review_recommended'));
  }
}
function ctcResult(
  input: AcousticAlignmentInput,
  raw: CtcWord[],
  source: { text: string; startOffset: number; endOffset: number }[],
  provider: string,
  modelSha256: string,
): AudioTextAlignmentResult {
  const offset = input.emissionRangeMs ? 0 : (input.audio.originalOffsetMs ?? 0);
  const words = raw.map((word, i) => {
    const expected = source[i]!;
    if (
      word.startOffset !== expected.startOffset ||
      word.endOffset !== expected.endOffset ||
      word.text !== expected.text ||
      !Number.isFinite(word.startMs) ||
      !Number.isFinite(word.endMs) ||
      word.startMs < 0 ||
      word.endMs <= word.startMs ||
      word.endMs + offset > input.audio.durationMs ||
      !Number.isFinite(word.confidence) ||
      word.confidence < 0 ||
      word.confidence > 1
    )
      throw new Error('英文 CTC 返回无效词边界');
    return {
      text: expected.text,
      sourceStartOffset: expected.startOffset,
      sourceEndOffset: expected.endOffset,
      timeStartMs: word.startMs + offset,
      timeEndMs: word.endMs + offset,
      status: 'needs_review' as const,
      confidence: word.confidence,
      evidence: ['english_ctc_standard', 'automatic_alignment_requires_review'],
    };
  });
  const segments = input.document.segments.map((s) => {
    const ws = words.filter(
      (w) => w.sourceStartOffset >= s.startOffset && w.sourceEndOffset <= s.endOffset,
    );
    const confidence = ws.length ? Math.min(ws[0]!.confidence, ws.at(-1)!.confidence) : 0;
    return {
      segmentId: s.id,
      sourceStartOffset: s.startOffset,
      sourceEndOffset: s.endOffset,
      timeStartMs: ws[0]?.timeStartMs ?? null,
      timeEndMs: ws.at(-1)?.timeEndMs ?? null,
      status: ws.length ? ('needs_review' as const) : ('unmatched' as const),
      confidence,
      evidence: [
        'english_ctc_standard',
        'automatic_alignment_requires_review',
        ...(ctcNeedsListeningReview(confidence, null, modelSha256)
          ? ['listening_review_recommended']
          : []),
      ],
    };
  });
  return {
    schemaVersion: 1,
    documentId: input.document.id,
    status: 'needs_review',
    segments,
    words,
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: words.length,
    sourceWordCount: words.length,
    timedWordCount: words.length,
    confidence: null,
    confidenceBasis: 'provider',
    method: 'acoustic_forced_alignment',
    provider,
    warnings: [...input.document.warnings],
  };
}
