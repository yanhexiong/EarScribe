import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { LOCAL_SPEECH_MODEL_IDS } from '@listening/contracts';
import {
  LocalJsonLineProcess,
  localTranscriptionInputSchema,
  projectRoot,
  resolveLocalOcrPython,
  installedAcceleratedSpeechModel,
  inferenceDiagnosticsSchema,
  resolveInferenceRoutes,
  vulkanModulePath,
  type InferenceRoute,
} from '@listening/runtime';
import { z } from 'zod';

export type ParsedLocalTranscriptionInput = z.output<typeof localTranscriptionInputSchema>;

export type LocalTranscriptionProgress = (
  key: string,
  label: string,
  detail?: string,
  completed?: number,
  total?: number,
  unitLabel?: string,
  unit?: 'bytes' | 'seconds' | 'count',
) => void;

const responseSchema = z.object({
  id: z.string(),
  model: z.enum(LOCAL_SPEECH_MODEL_IDS),
  inference: inferenceDiagnosticsSchema.optional(),
  language: z.string().nullable().optional(),
  durationMs: z.number().finite().nonnegative(),
  modelLoadMs: z.number().int().nonnegative(),
  inferenceMs: z.number().int().nonnegative(),
  text: z.string().trim().min(1),
  segments: z.array(
    z.object({
      text: z.string().trim().min(1),
      startMs: z.number().int().nonnegative(),
      endMs: z.number().int().positive(),
    }),
  ),
  words: z
    .array(
      z.object({
        text: z.string().trim().min(1),
        startMs: z.number().int().nonnegative(),
        endMs: z.number().int().positive(),
        confidence: z.number().finite().min(0).max(1).nullable(),
      }),
    )
    .min(1),
});

export type TranscriptionResponse = z.infer<typeof responseSchema>;

export interface LocalSpeechRecognitionInput {
  worker: LocalJsonLineProcess;
  modelDirectory: string;
  audioPath: string;
  input: ParsedLocalTranscriptionInput;
  signal: AbortSignal;
  progress: LocalTranscriptionProgress;
}

export interface LocalSpeechRecognitionResult {
  transcription: TranscriptionResponse;
  elapsedStarted: number;
}

export function openLocalTranscriptionWorker(
  threads: number,
  route?: InferenceRoute,
): LocalJsonLineProcess {
  const vulkan = route?.device === 'vulkan' && route.slot;
  const env = {
    ...process.env,
    ...route?.env,
    ...(vulkan ? { LISTENING_VULKAN_MODULE: vulkanModulePath(vulkan) } : {}),
    PYTHONIOENCODING: 'utf-8',
    LISTENING_OCR_CPU_THREADS: String(threads),
    OPENBLAS_NUM_THREADS: '1',
    OMP_NUM_THREADS: '1',
    MKL_NUM_THREADS: '1',
    HF_HUB_OFFLINE: '1',
  };
  return new LocalJsonLineProcess({
    command: vulkan ? process.execPath : (route?.python ?? resolveLocalOcrPython()),
    args: [
      join(
        projectRoot(),
        'scripts',
        vulkan ? 'vulkan-transcription.mjs' : 'local-transcription.py',
      ),
    ],
    env,
    idleMs: 1,
    startError: '本地语音环境无法启动，请在设置中安装本地推理环境。',
    stdinError: '本地语音识别输入通道已关闭。',
    exitError: '本地语音识别进程已退出，请重试任务。',
  });
}

/** Owns the local worker request protocol and the ASR progress sequence. */
export async function recognizeLocalSpeech(
  input: LocalSpeechRecognitionInput,
): Promise<LocalSpeechRecognitionResult> {
  const { worker, modelDirectory, audioPath, input: task, signal, progress } = input;
  const requestId = randomUUID();
  const elapsedStarted = performance.now();
  let completedAudioMs = 0;
  progress('load-local-speech-model', '加载本地语音模型', task.modelId, 0, 1, '模型', 'count');
  const raw = await worker.request({
    id: requestId,
    message: {
      id: requestId,
      modelDir: modelDirectory,
      audioPath,
      modelId: task.modelId,
      language: task.language,
      durationMs: task.endMs - task.startMs,
    },
    signal,
    timeoutMs: Math.min(43_200_000, Math.max(180_000, (task.endMs - task.startMs) * 2 + 60_000)),
    timeoutMessage: '本地语音识别超时，缩短范围后可重试。',
    onProgress: (event) => {
      if (event.stage === 'model_loaded') {
        progress(
          'load-local-speech-model',
          '加载本地语音模型',
          `模型已加载，用时 ${Math.max(0, Math.round(Number(event.elapsedMs) || 0))} 毫秒。`,
          1,
          1,
          '模型',
          'count',
        );
        progress(
          'local-speech-transcription',
          '本地语音转写',
          `0 / ${(task.endMs - task.startMs) / 1000} 秒`,
          0,
          (task.endMs - task.startMs) / 1000,
          undefined,
          'seconds',
        );
      } else if (event.stage === 'transcribing') {
        const done = Math.min(
          task.endMs - task.startMs,
          Math.max(completedAudioMs, Math.round(Number(event.completedMs) || 0)),
        );
        completedAudioMs = done;
        progress(
          'local-speech-transcription',
          '本地语音转写',
          `${(done / 1000).toFixed(1)} / ${((task.endMs - task.startMs) / 1000).toFixed(1)} 秒音频`,
          done / 1000,
          (task.endMs - task.startMs) / 1000,
          undefined,
          'seconds',
        );
      }
    },
  });
  if (raw.error) throw new Error(String(raw.error));
  const diagnostic = inferenceDiagnosticsSchema.safeParse(raw);
  const parsed = responseSchema.safeParse({
    ...raw,
    ...(diagnostic.success ? { inference: diagnostic.data } : {}),
  });
  if (!parsed.success) throw new Error('本地语音识别返回的数据格式不正确，请重试或缩短识别范围。');
  if (parsed.data.id !== requestId || parsed.data.model !== task.modelId)
    throw new Error('本地语音模型响应与当前任务不匹配');
  return { transcription: parsed.data, elapsedStarted };
}

export async function recognizeRoutedSpeech(
  input: Omit<LocalSpeechRecognitionInput, 'worker' | 'modelDirectory'> & {
    modelDirectory: string | undefined;
    dir: string;
    threads: number;
  },
) {
  const plan = await resolveInferenceRoutes(input.dir, 'speech', resolveLocalOcrPython());
  const failures = plan.unavailable;
  let last: unknown;
  for (const route of plan.routes) {
    const format =
      route.device === 'vulkan'
        ? 'ggml-vulkan'
        : route.device.startsWith('openvino-')
          ? 'openvino-ir'
          : undefined;
    const modelDirectory = format
      ? installedAcceleratedSpeechModel(input.input.modelId, format)
      : input.modelDirectory;
    if (!modelDirectory) {
      failures.push((format ?? 'CTranslate2') + ' model is unavailable');
      continue;
    }
    const worker = openLocalTranscriptionWorker(input.threads, route);
    let retained = false;
    try {
      const recognized = await recognizeLocalSpeech({ ...input, worker, modelDirectory });
      if (recognized.transcription.inference && failures.length)
        recognized.transcription.inference.fallbackReason = failures.join('; ');
      retained = true;
      return { ...recognized, worker };
    } catch (error) {
      input.signal.throwIfAborted();
      if (plan.strict || route.device === 'cpu') throw error;
      last = error;
      failures.push(route.device + ' speech inference failed');
    } finally {
      if (!retained) await worker.shutdown();
    }
  }
  throw last ?? new Error(failures.join('; ') || 'No local speech runtime is available.');
}
