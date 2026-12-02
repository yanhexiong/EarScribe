import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ProviderError, type TtsProvider, type TtsSynthesisResult } from '@listening/providers';
import {
  concatMp3Segments,
  concatWavSegments,
  maximumCombinedAudioBytes,
  reconcileRevisionAlignment,
  resolveFeatureModel,
  resolveMediaTool,
  runTool,
  saveMediaFromPath,
  type Runtime,
} from '@listening/runtime';
import { getMaterialRevisionDetail } from './material-content-routes.js';
import { markRequestCommitted, requestSignal } from './request-scope.js';
import { BinaryRouteResponse, type RouteRegistrar } from './route-adapter.js';
import { body, failure, params } from './server-route-input.js';

const synthesisOptions = z
  .object({
    voice: z.string().trim().min(1).max(200).optional(),
    speed: z.number().min(0.5).max(2).optional(),
  })
  .strict();
const speakInput = synthesisOptions.extend({ text: z.string().trim().min(1).max(600) });
const materialInput = synthesisOptions.extend({
  revisionId: z.string().trim().min(1).max(160).optional(),
});

async function withTts<T>(dir: string, run: (tts: TtsProvider) => Promise<T>): Promise<T> {
  try {
    return await run(resolveFeatureModel(dir, 'tts').ttsProvider);
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.kind === 'configuration') failure(422, '请在设置中配置云端语音合成模型。');
      if (error.kind === 'invalid_response') failure(502, '语音合成服务返回的音频无法读取。');
      if (error.status === 400 || error.status === 415)
        failure(502, '语音合成服务拒绝了请求，请检查模型、音色和播放速度。');
    }
    throw error;
  }
}

function audioResponse(result: TtsSynthesisResult): BinaryRouteResponse {
  return new BinaryRouteResponse(Buffer.from(result.audio), result.contentType);
}

export function registerTtsRoutes(route: RouteRegistrar, runtime: Runtime): void {
  const { app, dir, store } = runtime;
  const synthesizing = new Set<string>();

  route(
    'POST',
    '/tts/speak',
    async (request) => {
      const { text, ...options } = speakInput.parse(body(request));
      const signal = requestSignal(request);
      const result = await withTts(dir, (tts) =>
        tts.synthesize({ input: text, ...options, signal }),
      );
      signal.throwIfAborted();
      return audioResponse(result);
    },
    { processingTimeoutMs: 60_000 },
  );

  route(
    'POST',
    '/reviews/:cardId/speak',
    async (request) => {
      const cardId = params(request).cardId;
      const text = store.readTransaction(() => {
        const [due] = app.getDueReviews(1, [cardId]);
        if (!due) return undefined;
        const state = store.read({
          aggregate: 'reviewBatch',
          learnerId: 'local',
          cardIds: [cardId],
        });
        return state.segments.find((segment) => segment.id === due.segment.id)?.text.trim();
      });
      if (!text) return failure(404, '没有可朗读的到期复习卡片。');
      const options = synthesisOptions.parse(body(request));
      const signal = requestSignal(request);
      const result = await withTts(dir, (tts) =>
        tts.synthesize({ input: text, ...options, signal }),
      );
      signal.throwIfAborted();
      return audioResponse(result);
    },
    { processingTimeoutMs: 60_000 },
  );

  route(
    'POST',
    '/materials/:id/tts',
    async (request) => {
      const materialId = params(request).id;
      const { revisionId, ...options } = materialInput.parse(body(request));
      const detail = getMaterialRevisionDetail(runtime, materialId, revisionId);
      if (detail.material.mediaId) failure(409, '这份材料已有音频。');
      if (synthesizing.has(materialId)) failure(409, '正在为这份材料合成音频。');
      const study = detail.segments.filter(
        (segment) => !segment.excludedFromExercises && !segment.metadata && segment.text.trim(),
      );
      const revision = detail.revision;
      if (!revision || !study.length) return failure(400, '至少需要一句可用于学习的文稿。');

      const signal = requestSignal(request);
      synthesizing.add(materialId);
      try {
        const track = await withTts(dir, async (tts) => {
          const synthesize = (text: string, format: 'mp3' | 'wav') =>
            tts.synthesize({ input: text.trim(), ...options, format, signal });
          let size = 0;
          let format: 'wav' | 'mp3' = 'wav';
          const clips: TtsSynthesisResult[] = [];
          for (const segment of study) {
            signal.throwIfAborted();
            const clip = await synthesize(segment.text, format);
            size += clip.audio.length;
            if (size > maximumCombinedAudioBytes) failure(413, '合成音频超过 256 MB 上限。');
            if (clip.format === 'mp3') format = 'mp3';
            clips.push(clip);
          }
          try {
            if (clips.every((clip) => clip.format === 'wav')) {
              const { wav, ...timeline } = concatWavSegments(clips.map((clip) => clip.audio));
              return { ...timeline, audio: wav, format: 'wav' as const };
            }
            if (clips.every((clip) => clip.format === 'mp3'))
              return {
                ...concatMp3Segments(clips.map((clip) => clip.audio)),
                format: 'mp3' as const,
              };
          } catch {
            throw new ProviderError(
              'invalid_response',
              'Speech synthesis returned invalid or oversized audio.',
            );
          }

          const ffmpeg = resolveMediaTool('ffmpeg', dir);
          if (ffmpeg) {
            const wavs = await normalizeClips(dir, ffmpeg.path, clips, signal);
            const { wav, ...timeline } = concatWavSegments(wavs);
            return { ...timeline, audio: wav, format: 'wav' as const };
          }
          for (const [index, clip] of clips.entries()) {
            if (clip.format === 'mp3') continue;
            const mp3 = await synthesize(study[index]!.text, 'mp3');
            if (mp3.format !== 'mp3')
              failure(502, '服务返回了混合音频格式，请更换语音合成模型或安装 FFmpeg。');
            size += mp3.audio.length - clip.audio.length;
            if (size > maximumCombinedAudioBytes) failure(413, '合成音频超过 256 MB 上限。');
            clips[index] = mp3;
          }
          return { ...concatMp3Segments(clips.map((clip) => clip.audio)), format: 'mp3' as const };
        });
        const filename = `speech.${track.format}`;
        const path = join(dir, 'tmp', `${randomUUID()}.${track.format}`);
        try {
          await writeFile(path, track.audio, { mode: 0o600, signal });
          await saveMediaFromPath(dir, store, path, filename, undefined, signal, (media) => {
            const scale = track.format === 'mp3' ? media.durationMs / track.durationMs : 1;
            app.attachMaterialMedia(materialId, {
              mediaId: media.id,
              durationMs: media.durationMs,
              alignment: {
                revisionId: revision.id,
                requireCurrentRevision: !revisionId,
                expectedVersion: revision.version,
                ranges: track.ranges.map(({ startMs, endMs }, index) => ({
                  segmentId: study[index]!.id,
                  startMs: Math.round(startMs * scale),
                  endMs: Math.min(media.durationMs, Math.round(endMs * scale)),
                })),
              },
            });
            reconcileRevisionAlignment(runtime, revision.id, detail.segments);
          });
          markRequestCommitted(request);
          return getMaterialRevisionDetail(runtime, materialId, revision.id);
        } finally {
          await rm(path, { force: true }).catch(() => {});
        }
      } finally {
        synthesizing.delete(materialId);
      }
    },
    { processingTimeoutMs: 10 * 60_000 },
  );
}

async function normalizeClips(
  dir: string,
  ffmpeg: string,
  clips: readonly TtsSynthesisResult[],
  signal: AbortSignal,
): Promise<Uint8Array[]> {
  const temp = await mkdtemp(join(dir, 'tmp', 'speech-'));
  try {
    const wavs: Uint8Array[] = [];
    let size = 0;
    for (const [index, clip] of clips.entries()) {
      let audio = clip.audio;
      if (clip.format === 'mp3') {
        const input = join(temp, `${index}.mp3`);
        const output = join(temp, `${index}.wav`);
        await writeFile(input, audio, { signal });
        await runTool(
          ffmpeg,
          [
            '-v',
            'error',
            '-i',
            input,
            '-c:a',
            'pcm_s16le',
            '-fs',
            String(maximumCombinedAudioBytes),
            output,
          ],
          60_000,
          signal,
        );
        audio = await readFile(output, { signal });
      }
      size += audio.length;
      if (size > maximumCombinedAudioBytes) failure(413, '合成音频超过 256 MB 上限。');
      wavs.push(audio);
    }
    return wavs;
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
