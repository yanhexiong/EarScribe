import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { writeFile, rm, mkdtemp } from 'node:fs/promises';
import { projectRoot } from './config.js';
import { LocalJsonLineProcess } from './local-json-line-process.js';
import {
  inferenceDiagnosticsSchema,
  resolveInferenceRoutes,
  type InferenceRoute,
} from './inference-runtimes.js';
import {
  resolveLocalOcrCpuLayout,
  resolveLocalOcrFramePipelineCpuLayout,
  resolveLocalOcrPython,
  installedSubtitleModelDirectory,
} from './local-ocr-environment.js';
import { SubtitleChangeDetector } from './subtitle-keyframes.js';
import { withSubtitleRetry, type SubtitleRetryEvent } from './subtitle-retry.js';
import { videoFrame, videoFrameBatch } from './video-picture.js';
import {
  checkTranscriptSpelling,
  repairOcrSpacing,
  sortOcrReadingOrder,
  reviewChineseSubtitleLines,
} from '@listening/materials';
import type { Runtime } from './runtime.js';
import type {
  SubtitleOcrEngineKind,
  SubtitleOcrPreview,
  SubtitleOcrPreviewInput,
  SubtitleOcrPreviewLine,
  InferenceDiagnostics,
} from '@listening/contracts';
import type { CropWord } from '@listening/materials';
export interface OcrLine {
  box?: number[][];
  text: string;
  confidence: number | null;
  /** [text, left, right] per recognized word, in crop pixels. */
  words?: [string, number, number][];
}
export interface SubtitleOcrEngine {
  name: string;
  /** Explicitly permits bounded crop/OCR overlap; external engines leave this unset. */
  streamKeyframes?: boolean;
  framePipelineCpu?: {
    totalBudget: number;
    decodeThreads: number;
    ocrBudget: number;
    workers: number;
    intraThreads: number;
  };
  calibrationKind?: Exclude<SubtitleOcrEngineKind, 'api'>;
  preferredWidth?: number;
  /** Number of cropped frames sent to the local OCR process in one cancellable RPC. */
  frameBatchSize?: number;
  /** Worker may overlap independent image batches for non-local engines. */
  batchConcurrency?: 1 | 2;
  /** Local OCR geometry and temporal consensus; never applied to vision API wording. */
  cleanupLocalText?: boolean;
  /** Crop change threshold; undefined keeps every sampled frame. */
  keyframeThreshold?: number;
  /** Refresh independent local observations for word voting, even while visually static. */
  keyframeMaxReuseMs?: number;
  /** First/last visual-group seeds, then independent caption observations. */
  adaptiveObservations?: boolean;
  /** Audit hook, called after local selection and before any recognition request. */
  onPlan?(plan: {
    sampledFrames: number;
    selectedFrames: number;
    baseRequests: number;
  }): Promise<void> | void;
  /** API output keeps original spacing; spelling suggestions remain available. */
  restoreSpacing?: boolean;
  recognizeBatch?(images: Buffer[], signal?: AbortSignal): Promise<OcrLine[][]>;
  recognize(path: string, signal?: AbortSignal): Promise<OcrLine[]>;
  recognizeCropWords?(path: string, signal?: AbortSignal): Promise<CropWord[]>;
  close?(): void;
  shutdown?(): Promise<void>;
  getProfile?(): Record<string, number>;
  getInferenceDiagnostics?(): InferenceDiagnostics | undefined;
  drainWarnings?(): string[];
  onRetry?(event: SubtitleRetryEvent): void;
}
export class RapidOcrEngine implements SubtitleOcrEngine {
  readonly streamKeyframes: boolean;
  readonly framePipelineCpu: SubtitleOcrEngine['framePipelineCpu'];
  private profile: Record<string, number> = {};
  readonly calibrationKind: Exclude<SubtitleOcrEngineKind, 'api'>;
  getProfile() {
    return { ...this.profile };
  }
  private inference?: InferenceDiagnostics;
  getInferenceDiagnostics() {
    return this.inference;
  }
  readonly cleanupLocalText = true;
  private readonly framePipelineCpuLayout:
    Exclude<SubtitleOcrEngine['framePipelineCpu'], undefined> | undefined;
  readonly keyframeThreshold: number | undefined;
  readonly keyframeMaxReuseMs: number | undefined;
  readonly adaptiveObservations: boolean;
  readonly name: string;
  readonly preferredWidth: number;
  readonly frameBatchSize: number;
  private worker: LocalJsonLineProcess | undefined;
  private routing?: Awaited<ReturnType<typeof resolveInferenceRoutes>>;
  private nextRoute = 0;
  constructor(
    private options: { bilingual?: boolean; reserveAcousticThread?: boolean; dir?: string } = {},
  ) {
    this.framePipelineCpuLayout =
      options.bilingual && (process.env.LISTENING_OCR_DEVICE ?? 'cpu') === 'cpu'
        ? resolveLocalOcrFramePipelineCpuLayout()
        : undefined;
    if (options.reserveAcousticThread && this.framePipelineCpuLayout) {
      // CTC uses one core while frame decoding uses the other reserved core.
      // Keep the measured OCR worker/session layout unchanged.
      if (this.framePipelineCpuLayout.decodeThreads >= 2)
        this.framePipelineCpuLayout = {
          ...this.framePipelineCpuLayout,
          decodeThreads: this.framePipelineCpuLayout.decodeThreads - 1,
        };
      else if (this.framePipelineCpuLayout.ocrBudget >= 2) {
        const ocrBudget = this.framePipelineCpuLayout.ocrBudget - 1;
        const workers = Math.min(this.framePipelineCpuLayout.workers, ocrBudget);
        this.framePipelineCpuLayout = {
          ...this.framePipelineCpuLayout,
          ocrBudget,
          workers,
          intraThreads: Math.max(1, Math.floor(ocrBudget / workers)),
        };
      }
    }
    this.framePipelineCpu = this.framePipelineCpuLayout;
    this.streamKeyframes = Boolean(this.framePipelineCpuLayout?.decodeThreads);
    this.keyframeThreshold = options.bilingual ? 0.06 : 0.03;
    this.keyframeMaxReuseMs = options.bilingual ? 2500 : undefined;
    this.adaptiveObservations = !options.bilingual;
    this.preferredWidth = options.bilingual ? 960 : 1280;
    this.frameBatchSize = options.bilingual ? 32 : 8;
    this.calibrationKind = options.bilingual ? 'local_bilingual' : 'local_english';
    this.name = options.bilingual
      ? 'RapidOCR · EN PP-OCRv5 + 中文 PP-OCRv4（离线）'
      : 'RapidOCR · EN PP-OCRv5（离线）';
  }
  private createWorker(route?: InferenceRoute) {
    const cpu =
      this.options.bilingual && this.framePipelineCpuLayout
        ? {
            budget: this.framePipelineCpuLayout.ocrBudget,
            workers: this.framePipelineCpuLayout.workers,
          }
        : resolveLocalOcrCpuLayout();
    const modelDirectory = installedSubtitleModelDirectory();
    const env = {
      ...process.env,
      ...route?.env,
      PYTHONIOENCODING: 'utf-8',
      ...(modelDirectory ? { LISTENING_OCR_MODEL_DIR: modelDirectory } : {}),
      LISTENING_OCR_CPU_THREADS: String(cpu.budget),
      LISTENING_OCR_WORKERS: String(route && route.device !== 'cpu' ? 1 : cpu.workers),
      LISTENING_OCR_BILINGUAL: this.options.bilingual ? '1' : '0',
      OPENBLAS_NUM_THREADS: '1',
      GOTO_NUM_THREADS: '1',
      OMP_NUM_THREADS: '1',
      OMP_THREAD_LIMIT: '1',
      MKL_NUM_THREADS: '1',
      NUMEXPR_NUM_THREADS: '1',
      BLIS_NUM_THREADS: '1',
      VECLIB_MAXIMUM_THREADS: '1',
      OPENCV_FOR_THREADS_NUM: '1',
    };
    return new LocalJsonLineProcess({
      command: route?.python ?? resolveLocalOcrPython(),
      args: [join(projectRoot(), 'scripts', 'subtitle-ocr.py')],
      env,
      idleMs: 30000,
      startError: '本地 OCR 运行环境未安装，请在应用内启动本地运行环境安装任务。',
      stdinError: 'OCR 输入通道已关闭',
      exitError: '本地 OCR 进程已退出',
    });
  }
  close() {
    this.worker?.close(new Error('OCR 已停止'));
  }
  shutdown() {
    return this.worker?.shutdown(new Error('OCR 已停止')) ?? Promise.resolve();
  }
  async recognize(path: string, signal?: AbortSignal): Promise<OcrLine[]> {
    return (await this.request([path], signal, false))[0] ?? [];
  }
  async recognizeBatch(images: Buffer[], signal?: AbortSignal): Promise<OcrLine[][]> {
    signal?.throwIfAborted();
    const directory = await mkdtemp(join(tmpdir(), 'listening-ocr-batch-'));
    const paths = images.map((_, index) => join(directory, `${index}.jpg`));
    try {
      await Promise.all(
        paths.map((path, index) => writeFile(path, images[index]!, { mode: 0o600, signal })),
      );
      signal?.throwIfAborted();
      return await this.request(paths, signal, false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  async recognizeCropWords(path: string, signal?: AbortSignal): Promise<CropWord[]> {
    const lines = (await this.request([path], signal, true))[0] ?? [];
    return lines
      .filter((l) => l.box?.length)
      .map((l) => ({
        text: l.text,
        confidence: l.confidence ?? 0,
        bounds: {
          left: Math.min(...l.box!.map((p) => p[0]!)),
          right: Math.max(...l.box!.map((p) => p[0]!)),
          top: Math.min(...l.box!.map((p) => p[1]!)),
          bottom: Math.max(...l.box!.map((p) => p[1]!)),
        },
      }));
  }
  private async request(
    paths: string[],
    signal: AbortSignal | undefined,
    supplementalCrop: boolean,
  ): Promise<OcrLine[][]> {
    signal?.throwIfAborted();
    if (this.options.dir && !this.routing)
      this.routing = await resolveInferenceRoutes(this.options.dir, 'ocr', resolveLocalOcrPython());
    if (!this.routing) {
      this.worker ??= this.createWorker();
      return this.requestWorker(this.worker, paths, signal, supplementalCrop);
    }
    let failure: unknown;
    while (this.nextRoute < this.routing.routes.length) {
      const route = this.routing.routes[this.nextRoute]!;
      this.worker ??= this.createWorker(route);
      try {
        const lines = await this.requestWorker(this.worker, paths, signal, supplementalCrop);
        if (this.inference && this.routing.unavailable.length)
          this.inference.fallbackReason = this.routing.unavailable.join('; ');
        return lines;
      } catch (error) {
        signal?.throwIfAborted();
        if (this.routing.strict || route.device === 'cpu') throw error;
        failure = error;
        this.routing.unavailable.push(route.device + ' OCR failed');
        await this.worker.shutdown();
        this.worker = undefined;
        this.nextRoute++;
      }
    }
    throw (
      failure ??
      new Error(this.routing.unavailable.join('; ') || 'No local OCR runtime is available.')
    );
  }
  private async requestWorker(
    worker: LocalJsonLineProcess,
    paths: string[],
    signal: AbortSignal | undefined,
    supplementalCrop: boolean,
  ): Promise<OcrLine[][]> {
    const id = randomUUID();
    const response = await worker.request({
      id,
      message: {
        id,
        paths,
        bilingual: !supplementalCrop && this.options.bilingual === true,
        supplementalCrop,
      },
      signal,
      timeoutMs: 120000,
      timeoutMessage: '本地 OCR 超时',
    });
    if (response.error) throw new Error('本地 OCR 识别失败：' + String(response.error));
    const diagnostics = inferenceDiagnosticsSchema.safeParse(response);
    if (diagnostics.success) this.inference = diagnostics.data;
    if (!Array.isArray(response.lines) || response.lines.some((lines) => !Array.isArray(lines)))
      throw new Error('本地 OCR 返回的画面数量格式无效');
    if (response.profile && typeof response.profile === 'object') {
      for (const [key, value] of Object.entries(response.profile)) {
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
          this.profile[key] = [
            'cpuThreads',
            'cpuBudget',
            'workerCount',
            'workerLimit',
            'intraThreads',
          ].includes(key)
            ? value
            : key === 'workerModelInitSeconds'
              ? Math.max(this.profile[key] ?? 0, value)
              : (this.profile[key] ?? 0) + value;
      }
    }
    if (this.framePipelineCpuLayout) {
      this.profile.totalCpuBudget = this.framePipelineCpuLayout.totalBudget;
      this.profile.frameDecodeThreads = this.framePipelineCpuLayout.decodeThreads;
    }
    return response.lines as OcrLine[][];
  }
}
export function classifyOcrLines(
  lines: OcrLine[],
  filter: 'english' | 'all',
  reviewLocalTranslation = false,
): SubtitleOcrPreviewLine[] {
  const classified: SubtitleOcrPreviewLine[] = lines
    .filter((l) => l.text.trim())
    .map((l) => {
      const language = /\p{Script=Han}/u.test(l.text)
        ? 'zh'
        : /[a-z]/i.test(l.text)
          ? 'en'
          : 'other';
      return {
        ...(l.box?.length === 4 && l.box.every((p) => p.length === 2 && p.every(Number.isFinite))
          ? {
              bounds: {
                left: Math.min(...l.box.map((p) => p[0]!)),
                top: Math.min(...l.box.map((p) => p[1]!)),
                right: Math.max(...l.box.map((p) => p[0]!)),
                bottom: Math.max(...l.box.map((p) => p[1]!)),
              },
            }
          : {}),
        text: l.text.trim(),
        ...(l.words?.length &&
        l.words.map((w) => w[0]).join(' ') === l.text.trim().split(/\s+/).join(' ')
          ? { wordSpans: l.words.map(([text, left, right]) => ({ text, left, right })) }
          : {}),
        confidence: l.confidence === null ? null : Math.max(0, Math.min(1, l.confidence)),
        language,
        kept: filter === 'all' || language === 'en',
      };
    });
  return sortOcrReadingOrder(
    reviewLocalTranslation ? reviewChineseSubtitleLines(classified) : classified,
  );
}
export async function previewSubtitleOcr(
  runtime: Runtime,
  id: string,
  input: SubtitleOcrPreviewInput,
  engine: SubtitleOcrEngine,
  signal?: AbortSignal,
  includeCrops = true,
  processing: {
    /** Job-scoped, bounded cache of identical crops; never fuzzy-match changing subtitles. */
    cache?: Map<string, OcrLine[]>;
    visualState?: { detector: SubtitleChangeDetector; groupStartMs: number };
    images?: Buffer[];
    onFrame?: (completed: number, total: number) => void;
    onRetry?: (event: SubtitleRetryEvent) => void;
  } = {},
): Promise<SubtitleOcrPreview> {
  const frames: SubtitleOcrPreview['frames'] = [];
  const cache = processing.cache ?? new Map<string, OcrLine[]>();
  // Preview samples may span an entire movie; retain independent seeks for those.
  if (processing.images && processing.images.length !== input.timestampsMs.length)
    throw new Error('Prepared crop count must match timestamps');
  const crops =
    processing.images ??
    (includeCrops
      ? null
      : await videoFrameBatch(
          runtime,
          id,
          input.timestampsMs,
          engine.preferredWidth ?? 960,
          input.region,
          signal,
        ));
  const batchCrops = engine.recognizeBatch
    ? (crops ??
      (await Promise.all(
        input.timestampsMs.map((atMs) =>
          videoFrame(
            runtime,
            id,
            atMs,
            engine.preferredWidth ?? 960,
            input.region,
            signal,
            includeCrops,
          ),
        ),
      )))
    : null;
  const batchResults = new Map<string, OcrLine[]>();
  if (batchCrops && engine.recognizeBatch) {
    const missing = new Map<string, Buffer>();
    for (const bytes of batchCrops) {
      const key = createHash('sha256').update(bytes).digest('hex');
      if (!cache.has(key)) missing.set(key, bytes);
    }
    if (missing.size) {
      const recognize = () => engine.recognizeBatch!([...missing.values()], signal);
      // Interactive trials get one attempt. Only durable OCR jobs retry batches.
      const results = includeCrops
        ? await recognize()
        : await withSubtitleRetry(recognize, {
            signal,
            onRetry: (event) => {
              processing.onRetry?.(event);
              engine.onRetry?.(event);
            },
          });
      signal?.throwIfAborted();
      if (results.length !== missing.size) throw new Error('字幕 API 返回的画面数量不匹配');
      [...missing.keys()].forEach((key, i) => batchResults.set(key, results[i]!));
    }
  }
  for (const [index, atMs] of input.timestampsMs.entries()) {
    signal?.throwIfAborted();
    const bytes =
      batchCrops?.[index] ??
      crops?.[index] ??
      (await videoFrame(
        runtime,
        id,
        atMs,
        engine.preferredWidth ?? 960,
        input.region,
        signal,
        includeCrops,
      ));
    const key = createHash('sha256').update(bytes).digest('hex');
    const file = join(runtime.dir, 'tmp', randomUUID() + '.jpg');
    try {
      let recognized = cache.get(key);
      if (!recognized) {
        recognized = batchResults.get(key);
        if (!recognized) {
          await writeFile(file, bytes);
          recognized = await engine.recognize(file, signal);
        }
        signal?.throwIfAborted();
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        cache.set(key, recognized);
      }
      const lines = classifyOcrLines(
        recognized,
        input.lineFilter,
        engine.cleanupLocalText === true,
      );
      if (includeCrops)
        for (const line of lines) {
          if (line.language === 'en') {
            const repaired =
              engine.restoreSpacing === false ? { text: line.text } : repairOcrSpacing(line.text);
            line.rawText = line.text;
            line.text = repaired.text;
            line.spellingIssues = checkTranscriptSpelling(line.text).issues;
          }
        }
      if (processing.visualState?.detector.accept(bytes).changed)
        processing.visualState.groupStartMs = atMs;
      frames.push({
        ...(processing.visualState
          ? { visualGroupStartMs: processing.visualState.groupStartMs }
          : {}),
        atMs,
        cropUrl: includeCrops ? 'data:image/jpeg;base64,' + bytes.toString('base64') : null,
        lines,
      });
      processing.onFrame?.(index + 1, input.timestampsMs.length);
    } finally {
      await rm(file, { force: true });
    }
  }
  return {
    engine: engine.name,
    inference: engine.getInferenceDiagnostics?.(),
    frames,
    warnings: [
      ...(engine.drainWarnings?.() ?? []),
      ...(frames.some((f) => f.lines.some((l) => l.rawText !== undefined && l.rawText !== l.text))
        ? ['已恢复疑似粘连单词的空格，原始识别文字已保留，请检查拆词结果。']
        : []),
      ...(frames.some((f) => !f.lines.some((l) => l.kept))
        ? ['部分画面没有识别到保留语言的字幕，请调整区域或时间点。']
        : []),
      ...(frames.some((f) => f.lines.some((l) => l.spellingIssues?.length))
        ? ['发现疑似单词粘连或拼写问题，请检查识别文字；候选不会自动替换专有名词或原文。']
        : []),
    ],
  };
}
