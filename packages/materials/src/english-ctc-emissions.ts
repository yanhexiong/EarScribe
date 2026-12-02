import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, rmSync } from 'node:fs';
import {
  open,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

export const CTC_EMISSIONS_SCHEMA = 1;
export const CTC_EMISSIONS_MAX_BYTES = 512 * 1024 * 1024;
export const CTC_EMISSIONS_WINDOW_SAMPLES = 320_000;
export const CTC_EMISSIONS_CONTEXT_SAMPLES = 16_000;
export const CTC_EMISSIONS_SAMPLE_RATE = 16_000;
export const CTC_EMISSIONS_FRAME_SAMPLES = 320;
export const CTC_EMISSIONS_FRAME_MS =
  (CTC_EMISSIONS_FRAME_SAMPLES * 1000) / CTC_EMISSIONS_SAMPLE_RATE;

export interface CtcEmissionsKeyInput {
  audioSha256: string;
  modelSha256: string;
  normalizeInput?: boolean;
  executionKey?: string;
}

export interface CtcEmissionsPlan {
  identity: string;
  cachePath: string;
  outputPath?: string;
  root: string;
  hit: boolean;
}

interface CtcEmissionsManifest {
  identity: string;
  sha256: string;
  bytes: number;
  frameCount: number;
  sampleCount: number;
  inputName: 'audio' | 'input_values';
}

function decodeManifest(value: string): CtcEmissionsManifest | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    if (
      !('identity' in parsed) ||
      typeof parsed.identity !== 'string' ||
      !('sha256' in parsed) ||
      typeof parsed.sha256 !== 'string' ||
      !('bytes' in parsed) ||
      typeof parsed.bytes !== 'number' ||
      !('frameCount' in parsed) ||
      typeof parsed.frameCount !== 'number' ||
      !('sampleCount' in parsed) ||
      typeof parsed.sampleCount !== 'number' ||
      !('inputName' in parsed)
    )
      return undefined;
    const inputName = parsed.inputName;
    if (inputName !== 'audio' && inputName !== 'input_values') return undefined;
    return {
      identity: parsed.identity,
      sha256: parsed.sha256,
      bytes: parsed.bytes,
      frameCount: parsed.frameCount,
      sampleCount: parsed.sampleCount,
      inputName,
    };
  } catch {
    return undefined;
  }
}

async function removeOwnerFiles(ownerDir: string, identity: string) {
  await rm(join(ownerDir, identity), { recursive: true, force: true });
}

export interface CtcEmissionsRuntimeOptions {
  dataDir: string;
  modelPath: string;
  modelSha256: string;
  python: string;
  scriptPath: string;
  normalizeInput?: boolean;
  executionKey?: string;
}

export interface CtcEmissionsRequest {
  audioPath: string;
  mediaId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  cpuThreads?: number;
  windowWorkers?: number;
  onProgress?: (label: string, completed?: number, total?: number) => void;
}

export function ctcEmissionFrameRange(
  rangeMs: { startMs: number; endMs: number },
  frameCount: number,
) {
  if (
    !Number.isFinite(rangeMs.startMs) ||
    !Number.isFinite(rangeMs.endMs) ||
    rangeMs.startMs < 0 ||
    rangeMs.endMs <= rangeMs.startMs ||
    !Number.isInteger(frameCount) ||
    frameCount <= 0
  )
    throw new Error('CTC emissions 对齐范围无效');
  const startFrame = Math.max(0, Math.floor(rangeMs.startMs / CTC_EMISSIONS_FRAME_MS));
  const endFrame = Math.min(frameCount, Math.ceil(rangeMs.endMs / CTC_EMISSIONS_FRAME_MS));
  if (endFrame <= startFrame) throw new Error('CTC emissions 对齐范围没有覆盖任何帧');
  return { startFrame, endFrame };
}

type CtcProcessRunner = (
  command: string,
  args: string[],
  input: unknown,
  options: {
    signal?: AbortSignal;
    progress?: (label: string, completed?: number, total?: number) => void;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<unknown>;

function defaultCpuThreads() {
  const configured = Number(process.env.LISTENING_OCR_CPU_THREADS);
  if (Number.isInteger(configured) && configured > 0) return Math.min(configured, 32);
  return Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
}

export async function ensureCtcEmissions(
  request: CtcEmissionsRequest,
  options: CtcEmissionsRuntimeOptions,
  runProcess: CtcProcessRunner,
) {
  const plan = await createCtcEmissionsPlan({
    audioPath: request.audioPath,
    dataDir: options.dataDir,
    modelSha256: options.modelSha256,
    normalizeInput: options.normalizeInput,
    executionKey: options.executionKey,
    mediaId: request.mediaId,
    signal: request.signal,
  });
  if (plan.hit) return plan.cachePath;

  const cpuThreads = Math.max(
    1,
    Math.min(32, Math.floor(request.cpuThreads ?? defaultCpuThreads())),
  );
  const workers = Math.max(1, Math.min(cpuThreads, Math.floor(request.windowWorkers ?? 1)));
  const intraThreads = Math.max(1, Math.floor(cpuThreads / workers));
  try {
    const result = await runProcess(
      options.python,
      [options.scriptPath],
      {
        mode: 'prepareEmissions',
        audioPath: request.audioPath,
        modelPath: options.modelPath,
        outputPath: plan.outputPath,
        normalizeInput: options.normalizeInput,
        workers,
        intraThreads,
        cpuThreads,
      },
      {
        signal: request.signal,
        timeoutMs: request.timeoutMs,
        progress: request.onProgress,
      },
    );
    if (
      typeof result !== 'object' ||
      result === null ||
      !('frameCount' in result) ||
      typeof result.frameCount !== 'number' ||
      !Number.isInteger(result.frameCount) ||
      result.frameCount <= 0 ||
      !('sampleCount' in result) ||
      typeof result.sampleCount !== 'number' ||
      !('inputName' in result) ||
      (result.inputName !== 'audio' && result.inputName !== 'input_values')
    )
      throw new Error('英文 CTC emissions 预计算返回格式无效');
    if (request.signal?.aborted)
      throw Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
    await publishCtcEmissionsPlan(options.dataDir, plan, request.mediaId, {
      frameCount: result.frameCount,
      sampleCount: result.sampleCount,
      inputName: result.inputName,
    });
    return plan.cachePath;
  } finally {
    await discardCtcEmissionsPlan(plan);
  }
}

export async function hasCtcEmissions(
  input: CtcEmissionsRequest,
  options: {
    dataDir: string;
    modelSha256: string;
    normalizeInput?: boolean;
    executionKey?: string;
  },
) {
  const plan = await createCtcEmissionsPlan({
    audioPath: input.audioPath,
    dataDir: options.dataDir,
    modelSha256: options.modelSha256,
    normalizeInput: options.normalizeInput,
    executionKey: options.executionKey,
    mediaId: input.mediaId,
    signal: input.signal,
  });
  await discardCtcEmissionsPlan(plan);
  return plan.hit;
}

export async function createCtcEmissionsPlan(input: {
  audioPath: string;
  dataDir: string;
  modelSha256: string;
  normalizeInput?: boolean;
  executionKey?: string;
  mediaId?: string;
  signal?: AbortSignal;
}): Promise<CtcEmissionsPlan> {
  const audioSha256 = await sha256File(input.audioPath, input.signal);
  const identity = ctcEmissionsIdentity({
    audioSha256,
    modelSha256: input.modelSha256,
    normalizeInput: input.normalizeInput,
    executionKey: input.executionKey,
  });
  const paths = ctcEmissionsCachePaths(input.dataDir, identity);
  await mkdir(paths.root, { recursive: true });
  try {
    const info = await stat(paths.cachePath);
    if (info.isFile() && info.size > 0) {
      const manifest = decodeManifest(await readFile(paths.manifestPath, 'utf8'));
      const valid =
        manifest?.identity === identity &&
        info.size <= CTC_EMISSIONS_MAX_BYTES &&
        manifest.bytes === info.size &&
        manifest.sha256 === (await sha256File(paths.cachePath, input.signal)) &&
        manifest.frameCount > 0 &&
        manifest.sampleCount > 0;
      if (valid) {
        await touchCtcEmissions(paths.cachePath);
        await recordCtcEmissionsOwner(input.dataDir, identity, input.mediaId);
        return { identity, cachePath: paths.cachePath, root: paths.root, hit: true };
      }
      await rm(paths.cachePath, { force: true });
      await rm(paths.manifestPath, { force: true });
      await removeOwnerFiles(paths.ownerDir, identity);
    }
  } catch (error) {
    if (input.signal?.aborted)
      throw Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
    // A missing or unreadable cache entry is recomputed below.
  }
  await rm(paths.manifestPath, { force: true });
  return {
    identity,
    cachePath: paths.cachePath,
    outputPath: join(paths.root, `.${identity}.${process.pid}.${randomUUID()}.partial.npz`),
    root: paths.root,
    hit: false,
  };
}

export async function publishCtcEmissionsPlan(
  dataDir: string,
  plan: CtcEmissionsPlan,
  mediaId?: string,
  metadata?: Omit<CtcEmissionsManifest, 'identity' | 'sha256' | 'bytes'>,
) {
  if (plan.hit || !plan.outputPath) return;
  const file = await open(plan.outputPath, 'r');
  try {
    const magic = Buffer.alloc(4);
    const { bytesRead } = await file.read(magic, 0, magic.length, 0);
    if (bytesRead !== 4 || !magic.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
      throw new Error('CTC emissions 临时缓存格式无效');
  } finally {
    await file.close();
  }
  const info = await stat(plan.outputPath);
  if (info.size > CTC_EMISSIONS_MAX_BYTES) {
    await rm(plan.outputPath, { force: true });
    throw new Error('CTC emissions 缓存超过 512 MiB 上限');
  }
  if (
    !metadata ||
    metadata.frameCount <= 0 ||
    metadata.sampleCount <= 0 ||
    (metadata.inputName !== 'audio' && metadata.inputName !== 'input_values')
  )
    throw new Error('CTC emissions 缓存元数据无效');
  const manifest: CtcEmissionsManifest = {
    identity: plan.identity,
    sha256: await sha256File(plan.outputPath),
    bytes: info.size,
    ...metadata,
  };
  const { manifestPath } = ctcEmissionsCachePaths(dataDir, plan.identity);
  const temporaryManifest = `${manifestPath}.${process.pid}.${randomUUID()}.partial`;
  await writeFile(temporaryManifest, JSON.stringify(manifest));
  await rename(plan.outputPath, plan.cachePath);
  await rename(temporaryManifest, manifestPath);
  await recordCtcEmissionsOwner(dataDir, plan.identity, mediaId);
  await pruneCtcEmissions(dataDir, CTC_EMISSIONS_MAX_BYTES, plan.identity);
}

export async function discardCtcEmissionsPlan(plan: CtcEmissionsPlan) {
  if (plan.outputPath) await rm(plan.outputPath, { force: true });
}

export async function sha256File(path: string, signal?: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    if (signal?.aborted)
      throw Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
    hash.update(chunk);
  }
  if (signal?.aborted)
    throw Object.assign(new Error('英文 CTC 任务已取消'), { name: 'AbortError' });
  return hash.digest('hex');
}

export function ctcEmissionsIdentity(input: CtcEmissionsKeyInput) {
  const audioSha256 = input.audioSha256.toLowerCase();
  const modelSha256 = input.modelSha256.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(audioSha256) || !/^[a-f0-9]{64}$/.test(modelSha256))
    throw new Error('CTC emissions 缓存需要有效的音频与模型 SHA256');
  const parameters = createHash('sha256')
    .update(
      JSON.stringify({
        schema: CTC_EMISSIONS_SCHEMA,
        sampleRate: CTC_EMISSIONS_SAMPLE_RATE,
        windowSamples: CTC_EMISSIONS_WINDOW_SAMPLES,
        contextSamples: CTC_EMISSIONS_CONTEXT_SAMPLES,
        frameSamples: CTC_EMISSIONS_FRAME_SAMPLES,
        normalizeInput: input.normalizeInput ?? null,
        executionKey: input.executionKey,
      }),
    )
    .digest('hex');
  return `${audioSha256}-${modelSha256}-${parameters}`;
}

export function ctcEmissionsCachePaths(dataDir: string, identity: string) {
  const root = join(dataDir, 'ctc-emissions');
  return {
    root,
    cachePath: join(root, `${identity}.npz`),
    manifestPath: join(root, `${identity}.json`),
    ownerDir: join(root, 'owners'),
  };
}

export function ctcAudioCachePath(dataDir: string, mediaId: string, mediaSha256: string) {
  const owner = createHash('sha256').update(mediaId).digest('hex');
  if (!/^[a-f0-9]{64}$/i.test(mediaSha256)) throw new Error('媒体内容 SHA256 无效');
  return join(dataDir, 'ctc-emissions', 'audio', `${owner}-${mediaSha256.toLowerCase()}.wav`);
}

export async function touchCtcAudioCache(path: string) {
  const now = new Date();
  await utimes(path, now, now);
}

export async function touchCtcEmissions(cachePath: string) {
  const now = new Date();
  await utimes(cachePath, now, now);
}

export async function recordCtcEmissionsOwner(
  dataDir: string,
  identity: string,
  mediaId: string | undefined,
) {
  if (!mediaId) return;
  const { ownerDir } = ctcEmissionsCachePaths(dataDir, identity);
  const ownerHash = createHash('sha256').update(mediaId).digest('hex');
  const identityOwnerDir = join(ownerDir, identity);
  await mkdir(identityOwnerDir, { recursive: true });
  const path = join(identityOwnerDir, `${ownerHash}.json`);
  const temporary = `${path}.${process.pid}.${randomUUID()}.partial`;
  await writeFile(temporary, JSON.stringify({ identity, mediaId }));
  await rename(temporary, path);
}

export async function pruneCtcEmissions(
  dataDir: string,
  maxBytes = CTC_EMISSIONS_MAX_BYTES,
  protectedIdentity?: string,
) {
  const { root, ownerDir } = ctcEmissionsCachePaths(dataDir, 'unused');
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.npz'))
      .map(async (entry) => {
        const path = join(root, entry.name);
        const info = await stat(path);
        return {
          identity: entry.name.slice(0, -4),
          path,
          size: info.size,
          modified: info.mtimeMs,
        };
      }),
  );
  const audioRoot = join(root, 'audio');
  const audioFiles = await readdir(audioRoot, { withFileTypes: true }).catch(() => []);
  const audioStats = await Promise.all(
    audioFiles
      .filter((entry) => entry.isFile() && entry.name.endsWith('.wav'))
      .map(async (entry) => {
        const path = join(audioRoot, entry.name);
        const info = await stat(path);
        return {
          identity: `audio:${entry.name}`,
          path,
          size: info.size,
          modified: info.mtimeMs,
        };
      }),
  );
  const existing = [
    ...files.filter((file): file is NonNullable<typeof file> => file !== undefined),
    ...audioStats,
  ];
  let total = existing.reduce((sum, file) => sum + file.size, 0);
  existing.sort((left, right) => left.modified - right.modified);
  for (const file of existing) {
    if (total <= maxBytes) break;
    if (file.identity === protectedIdentity) continue;
    await rm(file.path, { force: true });
    if (!file.identity.startsWith('audio:')) {
      await rm(join(root, `${file.identity}.json`), { force: true });
      await removeOwnerFiles(ownerDir, file.identity);
    }
    total -= file.size;
  }
}

export function removeEnglishCtcEmissionsForMedia(dataDir: string, mediaId: string) {
  const { root, ownerDir } = ctcEmissionsCachePaths(dataDir, 'unused');
  const audioRoot = join(root, 'audio');
  const ownerHash = createHash('sha256').update(mediaId).digest('hex');
  try {
    for (const name of readdirSync(audioRoot)) {
      if (name.startsWith(`${ownerHash}-`) && name.endsWith('.wav'))
        rmSync(join(audioRoot, name), { force: true });
    }
  } catch {
    // The audio cache has not been created.
  }
  let owners: string[];
  try {
    owners = readdirSync(ownerDir);
  } catch {
    return;
  }
  for (const entry of owners) {
    const identityDir = join(ownerDir, entry);
    let markers: string[];
    try {
      markers = readdirSync(identityDir);
    } catch {
      continue;
    }
    for (const marker of markers) {
      const markerPath = join(identityDir, marker);
      let record: unknown;
      try {
        record = JSON.parse(readFileSync(markerPath, 'utf8'));
      } catch {
        rmSync(markerPath, { force: true });
        continue;
      }
      if (
        typeof record === 'object' &&
        record !== null &&
        'mediaId' in record &&
        record.mediaId === mediaId
      )
        rmSync(markerPath, { force: true });
    }
    try {
      markers = readdirSync(identityDir);
    } catch {
      markers = [];
    }
    if (markers.length === 0) {
      const identity = entry;
      rmSync(join(root, `${identity}.npz`), { force: true });
      rmSync(join(root, `${identity}.json`), { force: true });
      rmSync(identityDir, { recursive: true, force: true });
    }
  }
}
