import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const addon = require(process.env.LISTENING_VULKAN_MODULE);
const native = await addon.loadWhisperModule('vulkan');
const emit = (message) => process.stdout.write(JSON.stringify(message) + '\n');

function wordsFromTokens(tokens, bounds) {
  const groups = [];
  for (const token of tokens) {
    if (!token.text) continue;
    const separate = /^\s|\p{Script=Han}/u.test(token.text);
    if (!groups.length || separate) groups.push([]);
    groups.at(-1).push(token);
  }
  let previous = bounds.startMs;
  return groups.flatMap((tokens) => {
    const text = tokens
      .map((token) => token.text)
      .join('')
      .trim();
    const lexemes = tokens.filter((token) => /[\p{L}\p{N}]/u.test(token.text));
    const anchors = lexemes.filter((token) => Number.isFinite(token.tDtw) && token.tDtw >= 0);
    if (!text || !anchors.length || previous >= bounds.endMs) return [];
    const startMs = Math.max(previous, Math.min(bounds.endMs - 1, Math.round(anchors[0].t0)));
    const endMs = Math.min(bounds.endMs, Math.max(startMs + 1, Math.round(anchors.at(-1).tDtw)));
    previous = endMs;
    return [{ text, startMs, endMs, confidence: null }];
  });
}

async function transcribe(request) {
  const { id, modelId, modelDir, audioPath, language, durationMs } = request;
  if (!(await stat(modelDir)).isFile() || !(await stat(audioPath)).isFile())
    throw new Error('Vulkan model or audio is unavailable.');
  const started = performance.now();
  let context;
  const log = [];
  native.WhisperContext.toggleNativeLog(true, (_level, message) => {
    if (/vulkan|backend_init_gpu/iu.test(message)) log.push(message);
  });
  try {
    context = await addon.initWhisper(
      { filePath: modelDir, useGpu: true, dtwAheadsPreset: modelId },
      'vulkan',
    );
    const modelLoadMs = Math.round(performance.now() - started);
    if (!context.dtw) throw new Error('Whisper DTW word timing did not activate.');
    emit({ id, event: 'progress', stage: 'model_loaded', elapsedMs: modelLoadMs });
    const inferenceStarted = performance.now();
    const response = await context.transcribeFile(audioPath, {
      language: modelId === 'small.en' ? 'en' : language,
      maxThreads: Number(process.env.LISTENING_OCR_CPU_THREADS) || 4,
      includeTokens: true,
      tokenTimestamps: true,
      beamSize: 1,
      onProgress: (value) =>
        emit({
          id,
          event: 'progress',
          stage: 'transcribing',
          completedMs: (durationMs * value) / 100,
        }),
    }).promise;
    const backend = log.join('').match(/using (Vulkan\d+) backend/iu)?.[1];
    if (!backend) throw new Error('Whisper did not activate Vulkan.');
    const modelDevice = log
      .join('')
      .match(/ggml_vulkan:\s*0\s*=\s*([^|\r\n]+)/iu)?.[1]
      ?.trim();
    const segments = [];
    const words = [];
    for (const segment of response.segments) {
      const text = segment.text.trim();
      const row = {
        text,
        startMs: Math.max(0, Math.round(segment.t0)),
        endMs: Math.min(durationMs, Math.round(segment.t1)),
      };
      if (!text || row.endMs <= row.startMs) continue;
      segments.push(row);
      words.push(...wordsFromTokens(segment.tokens ?? [], row));
    }
    if (!words.length) throw new Error('Vulkan Whisper produced no DTW word timestamps.');
    return {
      id,
      model: modelId,
      language: response.language,
      durationMs,
      modelLoadMs,
      inferenceMs: Math.round(performance.now() - inferenceStarted),
      text: segments.map((value) => value.text).join('\n\n'),
      segments,
      words,
      actualProfile: 'directml',
      actualDevice: modelDevice || process.env.LISTENING_INFERENCE_DEVICE_NAME || backend,
      executionProvider: 'whisper.cpp Vulkan',
      fallbackReason: null,
    };
  } finally {
    try {
      await context?.release();
    } finally {
      native.WhisperContext.toggleNativeLog(false);
    }
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  let id;
  try {
    const request = JSON.parse(line);
    id = request.id;
    emit(await transcribe(request));
  } catch (error) {
    emit({ id, error: error instanceof Error ? error.message : 'Vulkan Whisper failed.' });
  }
}
